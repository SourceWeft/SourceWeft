import type { DrainController } from "./drain-controller";
import type { ActiveJobCounts, DrainJobRunner } from "./drain-job";

/** After the limit: how long interrupted chat turns and run-once jobs get to return. */
export const DRAIN_SETTLE_MS = 10_000;
/** After that: how long returning the rest and the queue library's own close may take. */
export const DRAIN_RETURN_MS = 3_000;
/**
 * Before the limit: how long a worker with no running job waits for the queue
 * library to close before it exits anyway. Without this cap a worker whose
 * Redis is unreachable (so `Worker.close()` never resolves) with nothing left
 * to do would wait out the whole limit, which may be set to tens of minutes.
 */
export const DRAIN_IDLE_CLOSE_MS = 30_000;

export type WorkerDrainResult = {
  outcome: "drained" | "limit_reached";
  activeAtStart: number;
  /** Jobs that ended on their own before the limit. */
  finished: number;
  interrupted: number;
  returned: number;
  /** Jobs still running when the process exits. */
  left: number;
};

type DrainLog = (message: string, fields: Record<string, unknown>) => void;

function totalActive(counts: ActiveJobCounts): number {
  return counts.chatTurn + counts.rerunnable + counts.runOnce;
}

function timeout(ms: number): { promise: Promise<void>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout>;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/**
 * Resolves once the worker has had no job running for `idleCloseMs` without the
 * queue library having closed. The active count is polled on a one-second
 * interval; a job that becomes active again (one fetched just before the close
 * began can still start) restarts the clock. `cancel` clears every timer it
 * owns and must be called on every path out of the wait.
 */
function whenIdleForTooLong(input: {
  active: () => ActiveJobCounts;
  idleCloseMs: number;
}): { promise: Promise<void>; cancel: () => void } {
  let interval: ReturnType<typeof setInterval> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };
  const promise = new Promise<void>((resolve) => {
    const check = () => {
      if (totalActive(input.active()) === 0) {
        if (idleTimer === undefined) {
          idleTimer = setTimeout(resolve, input.idleCloseMs);
        }
      } else {
        clearIdleTimer();
      }
    };
    check();
    interval = setInterval(check, 1_000);
  });
  return {
    promise,
    cancel: () => {
      if (interval !== undefined) {
        clearInterval(interval);
      }
      clearIdleTimer();
    },
  };
}

/**
 * The worker has already stopped taking jobs (`closeWorkers`). This waits for
 * the first of three things before the limit:
 *   - the queue library finishes closing (every running job ended on its own) —
 *     the drain is done;
 *   - nothing has run for `idleCloseMs` while that close is stuck (Redis
 *     unreachable) — the worker exits anyway instead of waiting out the limit;
 *   - the limit passes with jobs still running.
 * Only in the last case are chat turns interrupted (so their threads free up at
 * once), given up to `settleMs` to end, and the rest of the rerunnable jobs
 * returned to the queue right before the process exits, so a job that gets rerun
 * elsewhere almost never overlaps its own abandoned execution here. After the
 * return it does not idle for the queue library to close while any job is still
 * running, so the abandoned execution does not run next to its re-run.
 */
export async function drainWorkerForShutdown(input: {
  closeWorkers: () => Promise<unknown>;
  drain: DrainController;
  limitMs: number;
  jobs: Pick<DrainJobRunner, "active" | "whenOnlyRerunnableRemain" | "returnRemaining">;
  interruptActiveChatRuns: () => number;
  log: DrainLog;
  settleMs?: number;
  returnMs?: number;
  idleCloseMs?: number;
}): Promise<WorkerDrainResult> {
  const settleMs = input.settleMs ?? DRAIN_SETTLE_MS;
  const returnMs = input.returnMs ?? DRAIN_RETURN_MS;
  const idleCloseMs = input.idleCloseMs ?? DRAIN_IDLE_CLOSE_MS;

  const activeAtStart = totalActive(input.jobs.active());
  input.drain.begin(input.limitMs);
  input.log("Worker drain started", {
    activeJobs: activeAtStart,
    limitSeconds: input.limitMs / 1000,
  });

  // The same drained result for both the clean close and the idle-close path:
  // the jobs that were running are done, only the connections differ.
  const drainedResult = (): WorkerDrainResult => ({
    outcome: "drained",
    activeAtStart,
    finished: activeAtStart,
    interrupted: 0,
    returned: 0,
    left: 0,
  });

  const closing = input.closeWorkers();
  const idle = whenIdleForTooLong({
    active: () => input.jobs.active(),
    idleCloseMs,
  });
  let preLimitEnd: "closed" | "idle_close" | "expired";
  try {
    preLimitEnd = await Promise.race([
      closing.then(() => "closed" as const),
      idle.promise.then(() => "idle_close" as const),
      input.drain.whenExpired().then(() => "expired" as const),
    ]);
  } finally {
    idle.cancel();
  }

  let result: WorkerDrainResult;
  if (preLimitEnd === "closed") {
    result = drainedResult();
  } else if (preLimitEnd === "idle_close") {
    input.log("Worker queues did not close after the last job ended", {
      waitedSeconds: idleCloseMs / 1000,
    });
    result = drainedResult();
  } else {
    const finished = Math.max(
      0,
      activeAtStart - totalActive(input.jobs.active()),
    );
    const interrupted = input.interruptActiveChatRuns();

    const settleWait = timeout(settleMs);
    await Promise.race([
      input.jobs.whenOnlyRerunnableRemain(),
      settleWait.promise,
    ]);
    settleWait.cancel();

    let returnResult: { returned: number; failed: number } | undefined;
    const returnWait = timeout(returnMs);
    const returnStep = (async () => {
      returnResult = await input.jobs.returnRemaining();
      // Only wait for the queue library to close when nothing is still
      // running; a job still active here (an unsettled chat turn, a run-once
      // job, a job whose return failed) would keep `closing` pending, and
      // idling for it would let the abandoned execution run beside its re-run.
      if (totalActive(input.jobs.active()) === 0) {
        await closing;
      }
    })();
    // If the return-wait timer wins the race, a later rejection of the inner
    // block or of `closing` must not surface as an unhandled rejection.
    returnStep.catch(() => {});
    await Promise.race([returnStep, returnWait.promise]);
    returnWait.cancel();

    result = {
      outcome: "limit_reached",
      activeAtStart,
      finished,
      interrupted,
      returned: returnResult?.returned ?? 0,
      left: totalActive(input.jobs.active()),
    };
  }

  input.log("Worker drain ended", result);
  return result;
}

/**
 * The stop-signal handler. The first call runs the drain and exits; later
 * calls return the same promise and change nothing.
 */
export function createWorkerShutdown(
  input: Parameters<typeof drainWorkerForShutdown>[0] & {
    stopHeartbeat: () => void;
    exit: (code: number) => void;
    logError: DrainLog;
  },
): () => Promise<void> {
  let shutdownPromise: Promise<void> | undefined;

  return () => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        input.stopHeartbeat();
        try {
          const result = await drainWorkerForShutdown(input);
          input.exit(result.left === 0 ? 0 : 1);
        } catch (error) {
          const normalized =
            error instanceof Error ? error : new Error(String(error));
          input.logError("Worker drain failed", {
            error: normalized.message,
            errorName: normalized.name,
            stack: normalized.stack,
          });
          input.exit(1);
        }
      })();
    }
    return shutdownPromise;
  };
}
