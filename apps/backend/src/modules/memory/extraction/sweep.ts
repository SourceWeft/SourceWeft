/**
 * The periodic sweep that queues automatic memory extraction, and the two
 * housekeeping purges that run with it.
 *
 * The sweep is a cheap pre-filter: `runMemoryExtraction` re-checks eligibility,
 * suspension, switches, BYOK, the daily cap and the cursor's backoff itself.
 */
import { and, asc, eq, lt, sql } from "drizzle-orm";
import {
  db,
  memoryExtractionCalls,
  memoryExtractionCursors,
  threads,
  userMemories,
  workspaces,
} from "@sourceweft/db";
import { logger } from "../../../shared/logger";
import { resolveMemoryProfile } from "./profile";
import { enqueueMemoryExtraction, type MemoryExtractJobPayload } from "./queue";
import { toErrorCode } from "./run";

/** A thread is read only after this long without a new message. */
export const MEMORY_IDLE_MS = 10 * 60_000;
/** Threads queued per sweep. */
export const MEMORY_SWEEP_LIMIT = 100;
/** Soft-deleted memories are physically removed after this long. */
export const SOFT_DELETED_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Call records only matter for the daily cap; kept for two days. */
export const EXTRACTION_CALL_RETENTION_MS = 2 * 24 * 60 * 60_000;

export type DueMemoryThread = MemoryExtractJobPayload;

export type ScheduleDueMemoryExtractionsDeps = {
  resolveProfile: () => Promise<unknown | null>;
  selectDue: (now: Date) => Promise<DueMemoryThread[]>;
  enqueue: (payload: MemoryExtractJobPayload) => Promise<unknown>;
};

/** The single selection statement: threads whose new user messages are ready to read. */
export async function selectDueMemoryThreads(
  now: Date,
): Promise<DueMemoryThread[]> {
  const idleBefore = new Date(now.getTime() - MEMORY_IDLE_MS);
  const readFrom = sql`greatest(${threads.memoryExtractAfter}, coalesce(${memoryExtractionCursors.processedMessageCreatedAt}, ${threads.memoryExtractAfter}))`;
  const rows = await db
    .select({
      teamId: threads.teamId,
      workspaceId: threads.workspaceId,
      userId: threads.createdBy,
      threadId: threads.id,
    })
    .from(threads)
    .innerJoin(workspaces, eq(workspaces.id, threads.workspaceId))
    .leftJoin(
      memoryExtractionCursors,
      eq(memoryExtractionCursors.threadId, threads.id),
    )
    .where(
      and(
        // The first four conditions mirror `threads_memory_sweep_idx`'s
        // predicate so the planner can use that partial index.
        sql`${threads.origin} = 'user'`,
        sql`${threads.parentThreadId} is null`,
        sql`${threads.visibility} = 'private'`,
        sql`${threads.memoryEnabled} = true`,
        eq(workspaces.memoryEnabled, true),
        sql`${threads.createdBy} is not null`,
        lt(threads.lastMessageAt, idleBefore),
        sql`(${memoryExtractionCursors.nextAttemptAt} is null or ${memoryExtractionCursors.nextAttemptAt} <= ${now})`,
        // Cheap prefilter: a thread whose newest message is not after the
        // read-from point has nothing new, so skip the per-thread messages
        // probe below entirely.
        sql`${threads.lastMessageAt} > ${readFrom}`,
        sql`exists (select 1 from messages m where m.thread_id = ${threads.id} and m.role = 'user' and m.created_at > ${readFrom})`,
        sql`not exists (select 1 from chat_thread_runs r where r.thread_id = ${threads.id} and r.status in ('queued', 'running', 'cancel_requested', 'waiting_for_approval'))`,
      ),
    )
    .orderBy(asc(threads.lastMessageAt), asc(threads.id))
    .limit(MEMORY_SWEEP_LIMIT);
  return rows.flatMap((row) =>
    row.userId ? [{ ...row, userId: row.userId }] : [],
  );
}

/** Queues extraction for due threads; returns how many were queued. */
export async function scheduleDueMemoryExtractions(
  now: Date = new Date(),
  deps: Partial<ScheduleDueMemoryExtractionsDeps> = {},
): Promise<number> {
  const resolveProfile = deps.resolveProfile ?? (() => resolveMemoryProfile());
  const selectDue = deps.selectDue ?? selectDueMemoryThreads;
  const enqueue = deps.enqueue ?? enqueueMemoryExtraction;

  try {
    if (!(await resolveProfile())) return 0;
  } catch (error) {
    logger.warn("Memory extraction profile check failed", {
      code: toErrorCode(error),
    });
    return 0;
  }

  const due = await selectDue(now);
  let queued = 0;
  for (const payload of due) {
    try {
      await enqueue(payload);
      queued += 1;
    } catch (error) {
      logger.warn("Could not queue memory extraction", {
        code: toErrorCode(error),
      });
    }
  }
  return queued;
}

/** Physically deletes memories soft-deleted over 30 days ago (versions cascade). */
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

/** Deletes extraction call records older than two days. */
export async function purgeOldExtractionCalls(
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - EXTRACTION_CALL_RETENTION_MS);
  const rows = await db
    .delete(memoryExtractionCalls)
    .where(lt(memoryExtractionCalls.createdAt, cutoff))
    .returning({ id: memoryExtractionCalls.id });
  return rows.length;
}
