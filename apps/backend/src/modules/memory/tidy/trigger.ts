/**
 * The pure decision rules for the background memory tidy job: which memories a
 * tidy may touch, whether a unit is due, and when a unit is skipped. None of
 * these read the database or a model, so the whole trigger surface is unit
 * tested without either.
 */
import type { MemoryScope } from "@sourceweft/contracts/memory";

/** At least this long between two tidies of the same unit. */
export const TIDY_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** A tidy needs at least this many tidyable memories to be worth a model call. */
export const TIDY_MIN_MEMORIES = 2;

/**
 * A memory as the tidy job sees it: the fields the model is shown plus the
 * flags and timestamp the rules key on. Content and provenance never leave this
 * shape for the model — `fromByok` and locked rows are filtered out first.
 */
export type TidyMemory = {
  id: string;
  scope: MemoryScope;
  content: string;
  fromByok: boolean;
  locked: boolean;
  deletedAt: Date | null;
  updatedAt: Date;
};

/**
 * The memories a tidy may consider: live (not soft-deleted), not produced on a
 * member's own key (`fromByok`), and not locked (hand-owned). The spec forbids
 * ever sending a BYOK-derived or locked memory to the platform model or
 * modifying it, so they are dropped here before anything else runs.
 */
export function tidyableMemories(memories: TidyMemory[]): TidyMemory[] {
  return memories.filter(
    (memory) =>
      memory.deletedAt === null && !memory.fromByok && !memory.locked,
  );
}

/** The newest `updatedAt` among the memories, or null when there are none. */
export function maxUpdatedAt(memories: TidyMemory[]): Date | null {
  let newest: Date | null = null;
  for (const memory of memories) {
    if (newest === null || memory.updatedAt.getTime() > newest.getTime()) {
      newest = memory.updatedAt;
    }
  }
  return newest;
}

export type TidyTriggerDecision =
  | { ok: true }
  | { ok: false; reason: "too_few" | "too_soon" | "no_change" };

/**
 * Whether a unit should be tidied now. A unit qualifies when it holds at least
 * {@link TIDY_MIN_MEMORIES} tidyable memories and, once it has been tidied
 * before, at least {@link TIDY_MIN_INTERVAL_MS} has passed and some tidyable
 * memory changed strictly after the last tidy.
 *
 * `lastTidiedAt` null means the unit has never been tidied, so only the count
 * gate applies. The change gate is strict (`>`), so the tidy's own edits —
 * stamped at `lastTidiedAt` — never count as a change and never re-trigger it.
 */
export function evaluateTidyTrigger(input: {
  tidyableCount: number;
  newestUpdatedAt: Date | null;
  lastTidiedAt: Date | null;
  now: Date;
}): TidyTriggerDecision {
  if (input.tidyableCount < TIDY_MIN_MEMORIES) {
    return { ok: false, reason: "too_few" };
  }
  if (input.lastTidiedAt !== null) {
    if (
      input.now.getTime() - input.lastTidiedAt.getTime() <
      TIDY_MIN_INTERVAL_MS
    ) {
      return { ok: false, reason: "too_soon" };
    }
    if (
      input.newestUpdatedAt === null ||
      input.newestUpdatedAt.getTime() <= input.lastTidiedAt.getTime()
    ) {
      return { ok: false, reason: "no_change" };
    }
  }
  return { ok: true };
}

export type TidySkipReason =
  | "suspended"
  | "memory_off"
  | "workspace_off"
  | "auto_save_off";

/**
 * Why a unit's tidy must be skipped this round, or null when none apply. These
 * mirror the switches that turn memory off: a suspended account, the person's
 * memory master switch, the workspace's memory switch, and "save memories on
 * its own" (the same `memory.autoExtract` setting the chat save tool reads).
 */
export function tidyRunSkipReason(input: {
  suspended: boolean;
  memoryEnabled: boolean;
  workspaceMemoryEnabled: boolean;
  autoSave: boolean;
}): TidySkipReason | null {
  if (input.suspended) return "suspended";
  if (!input.memoryEnabled) return "memory_off";
  if (!input.workspaceMemoryEnabled) return "workspace_off";
  if (!input.autoSave) return "auto_save_off";
  return null;
}
