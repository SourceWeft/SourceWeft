import type { DrainController } from "./drain-controller";
import type { DrainJobRunner } from "./drain-job";

/** After the limit: how long interrupted chat turns and run-once jobs get to return. */
export const DRAIN_SETTLE_MS = 10_000;
/** After that: how long returning the rest and the queue library's own close may take. */
export const DRAIN_RETURN_MS = 3_000;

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

function totalActive(counts: {
  chatTurn: number;
  rerunnable: number;
  runOnce: number;
}): number {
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
 * At the drain limit, chat turns are interrupted first so their threads free
 * up at once; the rest is returned to the queue right before the process
 * exits, so a job that gets rerun elsewhere almost never overlaps its own
 * abandoned execution here.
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
}): Promise<WorkerDrainResult> {
  const settleMs = input.settleMs ?? DRAIN_SETTLE_MS;
  const returnMs = input.returnMs ?? DRAIN_RETURN_MS;

  const activeAtStart = totalActive(input.jobs.active());
  input.drain.begin(input.limitMs);
  input.log("Worker drain started", {
    activeJobs: activeAtStart,
    limitSeconds: input.limitMs / 1000,
  });

  const closing = input.closeWorkers();
  const endedByClosing = await Promise.race([
    closing.then(() => true as const),
    input.drain.whenExpired().then(() => false as const),
  ]);

  let result: WorkerDrainResult;
  if (endedByClosing) {
    result = {
      outcome: "drained",
      activeAtStart,
      finished: activeAtStart,
      interrupted: 0,
      returned: 0,
      left: 0,
    };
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
    await Promise.race([
      (async () => {
        returnResult = await input.jobs.returnRemaining();
        await closing;
      })(),
      returnWait.promise,
    ]);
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
          input.logError("Worker drain failed", { error });
          input.exit(1);
        }
      })();
    }
    return shutdownPromise;
  };
}
