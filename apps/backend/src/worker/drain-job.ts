import { WaitingError } from "bullmq";
import type { DrainCapability } from "./job-drain-capabilities";

/** The part of a BullMQ job this module touches. */
export type DrainableJob = {
  id?: string;
  name: string;
  token?: string;
  moveToWait(token?: string): Promise<unknown>;
};

export type ActiveJobCounts = {
  chatTurn: number;
  rerunnable: number;
  runOnce: number;
};

export type DrainJobRunner = {
  /**
   * Runs `process` for `job` and tracks it as active until it settles.
   * Rejects with BullMQ's WaitingError if the job was returned to the queue.
   */
  run<T>(job: DrainableJob, process: () => Promise<T>): Promise<T>;
  active(): ActiveJobCounts;
  /** Resolves once no chat-turn or run-once job is active. */
  whenOnlyRerunnableRemain(): Promise<void>;
  /** Returns every active rerunnable job to the queue. Never rejects. */
  returnRemaining(): Promise<{ returned: number; failed: number }>;
};

type ActiveEntry = {
  job: DrainableJob;
  capability: DrainCapability;
  returnToQueue: () => void;
};

export function createDrainJobRunner(input: {
  capabilityOf: (jobName: string) => DrainCapability;
  onReturnFailed?: (job: DrainableJob, error: Error) => void;
}): DrainJobRunner {
  const active = new Set<ActiveEntry>();
  let onlyRerunnableWaiters: Array<() => void> = [];

  function counts(): ActiveJobCounts {
    const result: ActiveJobCounts = { chatTurn: 0, rerunnable: 0, runOnce: 0 };
    for (const entry of active) {
      if (entry.capability === "chat-turn") result.chatTurn += 1;
      else if (entry.capability === "rerunnable") result.rerunnable += 1;
      else result.runOnce += 1;
    }
    return result;
  }

  function wakeOnlyRerunnableWaiters(): void {
    if (onlyRerunnableWaiters.length === 0) return;
    const { chatTurn, runOnce } = counts();
    if (chatTurn > 0 || runOnce > 0) return;
    const waiters = onlyRerunnableWaiters;
    onlyRerunnableWaiters = [];
    for (const resolve of waiters) resolve();
  }

  // The failure callback is the caller's and may throw; its contract is that
  // returnRemaining never rejects, so a throw here must not stop the remaining
  // returns.
  function reportReturnFailure(job: DrainableJob, error: Error): void {
    try {
      input.onReturnFailed?.(job, error);
    } catch {
      // Swallowed on purpose: a broken callback cannot break the drain.
    }
  }

  return {
    async run<T>(job: DrainableJob, process: () => Promise<T>): Promise<T> {
      const capability = input.capabilityOf(job.name);
      let returnToQueue!: () => void;
      const returned = new Promise<never>((_resolve, reject) => {
        returnToQueue = () => reject(new WaitingError());
      });
      const entry: ActiveEntry = { job, capability, returnToQueue };
      active.add(entry);
      try {
        // Inside the try so a synchronous throw from `process` still removes
        // the entry from the active set and reaches the caller as a rejection.
        const running = process();
        // The old run is abandoned once `returned` wins the race; swallow its
        // eventual rejection so it never surfaces as an unhandled rejection.
        running.catch(() => {});
        return await Promise.race([running, returned]);
      } finally {
        active.delete(entry);
        wakeOnlyRerunnableWaiters();
      }
    },

    active: counts,

    whenOnlyRerunnableRemain(): Promise<void> {
      return new Promise((resolve) => {
        onlyRerunnableWaiters.push(resolve);
        wakeOnlyRerunnableWaiters();
      });
    },

    async returnRemaining(): Promise<{ returned: number; failed: number }> {
      const rerunnable = [...active].filter((entry) => entry.capability === "rerunnable");
      let returned = 0;
      let failed = 0;
      for (const entry of rerunnable) {
        // A job that finished while an earlier entry's moveToWait was awaited
        // is no longer active: it must not be sent moveToWait or reported.
        if (!active.has(entry)) {
          continue;
        }
        if (!entry.job.token) {
          failed += 1;
          reportReturnFailure(entry.job, new Error("Missing token"));
          continue;
        }
        try {
          await entry.job.moveToWait(entry.job.token);
          returned += 1;
          entry.returnToQueue();
        } catch (error) {
          failed += 1;
          reportReturnFailure(entry.job, error as Error);
        }
      }
      return { returned, failed };
    },
  };
}
