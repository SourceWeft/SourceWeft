/**
 * The periodic sweep that queues background memory tidies, and the soft-deleted
 * memory purge that runs with it.
 *
 * The sweep is a cheap pre-filter: it finds (user, workspace) units whose
 * backoff is due and that were last tidied over a day ago, and leaves the exact
 * trigger — at least two tidyable memories and a change since the last tidy,
 * across both scopes — to `runMemoryTidy`, which re-checks everything.
 */
import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import { db, memoryTidyRuns, userMemories, workspaces } from "@sourceweft/db";
import { logger } from "../../../shared/logger";
import { resolveMemoryProfile } from "./profile";
import { enqueueMemoryTidy, type MemoryTidyJobPayload } from "./queue";
import { TIDY_MIN_INTERVAL_MS } from "./trigger";
import { toErrorCode } from "./run";

/** Units queued per sweep. */
export const TIDY_SWEEP_LIMIT = 100;
/** Soft-deleted memories are physically removed after this long. */
export const SOFT_DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type DueTidyUnit = MemoryTidyJobPayload;

export type ScheduleDueMemoryTidiesDeps = {
  resolveProfile: () => Promise<unknown | null>;
  selectDue: (now: Date) => Promise<DueTidyUnit[]>;
  enqueue: (payload: MemoryTidyJobPayload) => Promise<unknown>;
};

/**
 * Candidate units: a person who holds at least one live, tidyable (non-BYOK,
 * unlocked) `workspace`-scope memory in a workspace whose memory is on, whose
 * tidy backoff is due and that was last tidied over {@link TIDY_MIN_INTERVAL_MS}
 * ago. User-scope memories are tidied inside whichever of a person's workspace
 * units runs, so they need no candidate of their own.
 */
export async function selectDueTidyUnits(now: Date): Promise<DueTidyUnit[]> {
  const tidiedBefore = new Date(now.getTime() - TIDY_MIN_INTERVAL_MS);
  const rows = await db
    .selectDistinct({
      userId: userMemories.userId,
      teamId: userMemories.teamId,
      workspaceId: userMemories.workspaceId,
    })
    .from(userMemories)
    .innerJoin(workspaces, eq(workspaces.id, userMemories.workspaceId))
    .leftJoin(
      memoryTidyRuns,
      and(
        eq(memoryTidyRuns.userId, userMemories.userId),
        eq(memoryTidyRuns.teamId, userMemories.teamId),
        eq(memoryTidyRuns.workspaceId, userMemories.workspaceId),
      ),
    )
    .where(
      and(
        eq(userMemories.scope, "workspace"),
        isNull(userMemories.deletedAt),
        eq(userMemories.fromByok, false),
        eq(userMemories.locked, false),
        eq(workspaces.memoryEnabled, true),
        or(
          isNull(memoryTidyRuns.nextAttemptAt),
          lt(memoryTidyRuns.nextAttemptAt, now),
        ),
        or(
          isNull(memoryTidyRuns.lastTidiedAt),
          lt(memoryTidyRuns.lastTidiedAt, tidiedBefore),
        ),
      ),
    )
    .orderBy(asc(userMemories.userId), asc(userMemories.workspaceId))
    .limit(TIDY_SWEEP_LIMIT);
  return rows.flatMap((row) =>
    row.teamId && row.workspaceId
      ? [{ userId: row.userId, teamId: row.teamId, workspaceId: row.workspaceId }]
      : [],
  );
}

/** Queues tidies for due units; returns how many were queued. */
export async function scheduleDueMemoryTidies(
  now: Date = new Date(),
  deps: Partial<ScheduleDueMemoryTidiesDeps> = {},
): Promise<number> {
  const resolveProfile = deps.resolveProfile ?? (() => resolveMemoryProfile());
  const selectDue = deps.selectDue ?? selectDueTidyUnits;
  const enqueue = deps.enqueue ?? enqueueMemoryTidy;

  try {
    if (!(await resolveProfile())) return 0;
  } catch (error) {
    logger.warn("Memory tidy profile check failed", { code: toErrorCode(error) });
    return 0;
  }

  const due = await selectDue(now);
  let queued = 0;
  for (const payload of due) {
    try {
      await enqueue(payload);
      queued += 1;
    } catch (error) {
      logger.warn("Could not queue memory tidy", { code: toErrorCode(error) });
    }
  }
  return queued;
}

/**
 * Physically deletes memories soft-deleted over 30 days ago (their versions
 * cascade). A tidy removal is a soft delete, so this is the window in which it
 * can still be restored from the database before it is gone for good.
 */
export async function purgeSoftDeletedMemories(
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - SOFT_DELETED_RETENTION_MS);
  const rows = await db
    .delete(userMemories)
    .where(lt(userMemories.deletedAt, cutoff))
    .returning({ id: userMemories.id });
  return rows.length;
}
