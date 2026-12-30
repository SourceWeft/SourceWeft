/**
 * The platform's stop grace period runs in a process that cannot see this
 * worker's state, so the deadline is not read from the environment here:
 * the caller passes `limitMs` into `begin`.
 */

export type DrainSnapshot =
  | { phase: "running" }
  | { phase: "draining"; startedAt: number; deadlineAt: number }
  | { phase: "expired"; startedAt: number; deadlineAt: number };

/** What job code may ask. Later steps read it from the handoff middleware. */
export type DrainReader = {
  snapshot(): DrainSnapshot;
  /** Resolves when the limit passes. Stays pending while no drain has begun. */
  whenExpired(): Promise<void>;
};

export type DrainController = DrainReader & {
  /** Starts the drain. Returns false and changes nothing if it already began. */
  begin(limitMs: number): boolean;
};

export function createDrainController(input?: {
  now?: () => number;
}): DrainController {
  const now = input?.now ?? Date.now;
  let snapshot: DrainSnapshot = { phase: "running" };
  let resolveExpired: () => void;
  const expired = new Promise<void>((resolve) => {
    resolveExpired = resolve;
  });

  return {
    snapshot: () => snapshot,
    whenExpired: () => expired,
    begin: (limitMs: number) => {
      if (snapshot.phase !== "running") {
        return false;
      }
      const startedAt = now();
      const deadlineAt = startedAt + limitMs;
      snapshot = { phase: "draining", startedAt, deadlineAt };
      setTimeout(() => {
        snapshot = { phase: "expired", startedAt, deadlineAt };
        resolveExpired();
      }, limitMs);
      return true;
    },
  };
}

/** The worker process's one drain state. */
export const workerDrain: DrainController = createDrainController();
