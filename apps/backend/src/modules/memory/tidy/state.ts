/**
 * Reads and writes of `memory_tidy_runs`, the per (user, workspace) record of
 * when the tidy last ran and its failure backoff.
 *
 * A unit that has only ever been parked (skipped before it tidied) is stored
 * with a sentinel `last_tidied_at` at the epoch, which the trigger treats the
 * same as "never tidied": the 24h gate and the change gate both pass, so the
 * unit is due again as soon as its backoff is up.
 */
import { and, eq } from "drizzle-orm";
import { memoryTidyRuns } from "@sourceweft/db";
import type { MemoryExecutor } from "../repository";

/** One person's memories in one workspace. */
export type TidyUnit = {
  userId: string;
  teamId: string;
  workspaceId: string;
};

export type TidyStateRow = typeof memoryTidyRuns.$inferSelect;

export type TidyState = {
  lastTidiedAt: Date;
  attempts: number;
  nextAttemptAt: Date | null;
};

/** The "never properly tidied" marker; the trigger treats it like no row. */
export const SENTINEL_LAST_TIDIED_AT = new Date(0);

function unitWhere(unit: TidyUnit) {
  return and(
    eq(memoryTidyRuns.userId, unit.userId),
    eq(memoryTidyRuns.teamId, unit.teamId),
    eq(memoryTidyRuns.workspaceId, unit.workspaceId),
  );
}

const conflictTarget = [
  memoryTidyRuns.userId,
  memoryTidyRuns.teamId,
  memoryTidyRuns.workspaceId,
];

export async function readTidyState(
  executor: MemoryExecutor,
  unit: TidyUnit,
): Promise<TidyState | null> {
  const [row] = await executor
    .select()
    .from(memoryTidyRuns)
    .where(unitWhere(unit))
    .limit(1);
  if (!row) return null;
  return {
    lastTidiedAt: row.lastTidiedAt,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
  };
}

/**
 * Mark the unit tidied: move `last_tidied_at` to `now` and clear the backoff.
 * Used after a successful apply and after a batch is given up on (so it is not
 * retried forever). The tidy's own edits are stamped at this same instant, so
 * the change gate never re-triggers on them.
 */
export async function recordTidied(
  executor: MemoryExecutor,
  unit: TidyUnit,
  now: Date,
): Promise<void> {
  await executor
    .insert(memoryTidyRuns)
    .values({
      ...unit,
      lastTidiedAt: now,
      attempts: 0,
      nextAttemptAt: null,
      lastErrorCode: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflictTarget,
      set: {
        lastTidiedAt: now,
        attempts: 0,
        nextAttemptAt: null,
        lastErrorCode: null,
        updatedAt: now,
      },
    });
}

/**
 * Park the unit until `nextAttemptAt` without claiming it was tidied: the
 * `last_tidied_at` watermark is untouched (a brand-new row gets the sentinel),
 * and the failure `attempts` are left alone. Used when the unit is skipped —
 * suspended, a switch off, or nothing to tidy — so the sweep does not re-queue
 * it every tick.
 */
export async function deferTidy(
  executor: MemoryExecutor,
  unit: TidyUnit,
  nextAttemptAt: Date,
): Promise<void> {
  const now = new Date();
  await executor
    .insert(memoryTidyRuns)
    .values({
      ...unit,
      lastTidiedAt: SENTINEL_LAST_TIDIED_AT,
      attempts: 0,
      nextAttemptAt,
      lastErrorCode: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflictTarget,
      set: { nextAttemptAt, updatedAt: now },
    });
}

/**
 * Hold the unit for a retryable failure: bump `attempts` and set the next
 * attempt time, leaving the watermark where it is (a brand-new row gets the
 * sentinel).
 */
export async function holdTidy(
  executor: MemoryExecutor,
  unit: TidyUnit,
  input: { attempts: number; nextAttemptAt: Date; lastErrorCode: string },
): Promise<void> {
  const now = new Date();
  await executor
    .insert(memoryTidyRuns)
    .values({
      ...unit,
      lastTidiedAt: SENTINEL_LAST_TIDIED_AT,
      attempts: input.attempts,
      nextAttemptAt: input.nextAttemptAt,
      lastErrorCode: input.lastErrorCode,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflictTarget,
      set: {
        attempts: input.attempts,
        nextAttemptAt: input.nextAttemptAt,
        lastErrorCode: input.lastErrorCode,
        updatedAt: now,
      },
    });
}
