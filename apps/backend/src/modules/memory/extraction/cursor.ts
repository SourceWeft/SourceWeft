/**
 * Reads and writes of `memory_extraction_cursors`, the per-thread record of how
 * far automatic extraction has read and when it may next try.
 *
 * A cursor that has never advanced is stored with a sentinel position (empty id
 * at the epoch), which sorts before every real message: a defer or a retry can
 * record backoff bookkeeping for a brand-new thread without pretending it
 * processed a message it did not.
 */
import { eq, sql } from "drizzle-orm";
import { memoryExtractionCursors } from "@sourceweft/db";
import type { MemoryExecutor } from "../repository";
import type { ExtractionCursor } from "./input";

export type CursorRow = typeof memoryExtractionCursors.$inferSelect;

/** The "nothing processed yet" position; sorts before any real message. */
export const SENTINEL_CURSOR_POSITION = {
  processedMessageId: "",
  processedMessageCreatedAt: new Date(0),
};

export async function readCursor(
  executor: MemoryExecutor,
  threadId: string,
): Promise<CursorRow | null> {
  const [row] = await executor
    .select()
    .from(memoryExtractionCursors)
    .where(eq(memoryExtractionCursors.threadId, threadId))
    .limit(1);
  return row ?? null;
}

/** The current cursor position, or null when the thread has no cursor yet. */
export async function readCursorPosition(
  executor: MemoryExecutor,
  threadId: string,
): Promise<ExtractionCursor | null> {
  const row = await readCursor(executor, threadId);
  if (!row) return null;
  return {
    messageId: row.processedMessageId,
    createdAt: row.processedMessageCreatedAt,
  };
}

/**
 * Move the cursor forward to `last` and clear every failure/backoff field. The
 * move is forward-only: if a concurrent run already advanced the cursor to or
 * past `last`, the update is skipped so the cursor never jumps backward over a
 * newer applied batch.
 */
export async function advanceCursor(
  executor: MemoryExecutor,
  input: {
    threadId: string;
    userId: string;
    last: { id: string; createdAt: Date };
    lastErrorCode?: string | null;
  },
): Promise<void> {
  const values = {
    threadId: input.threadId,
    userId: input.userId,
    processedMessageId: input.last.id,
    processedMessageCreatedAt: input.last.createdAt,
    attempts: 0,
    nextAttemptAt: null,
    lastErrorCode: input.lastErrorCode ?? null,
    updatedAt: new Date(),
  };
  await executor
    .insert(memoryExtractionCursors)
    .values(values)
    .onConflictDoUpdate({
      target: memoryExtractionCursors.threadId,
      set: {
        processedMessageId: values.processedMessageId,
        processedMessageCreatedAt: values.processedMessageCreatedAt,
        attempts: 0,
        nextAttemptAt: null,
        lastErrorCode: values.lastErrorCode,
        updatedAt: values.updatedAt,
      },
      // Only overwrite when the new position is strictly ahead of the stored
      // one — `(createdAt, id)` is the thread's total order.
      setWhere: sql`(${memoryExtractionCursors.processedMessageCreatedAt}, ${memoryExtractionCursors.processedMessageId}) < (${input.last.createdAt}, ${input.last.id})`,
    });
}

/**
 * Hold the cursor where it is and set only when it may next be tried, without
 * disturbing the failure `attempts`. Used by the daily cap, which is not a
 * failure. A brand-new thread gets the sentinel position and a zero attempt
 * count.
 */
export async function deferCursor(
  executor: MemoryExecutor,
  input: { threadId: string; userId: string; nextAttemptAt: Date },
): Promise<void> {
  await executor
    .insert(memoryExtractionCursors)
    .values({
      threadId: input.threadId,
      userId: input.userId,
      processedMessageId: SENTINEL_CURSOR_POSITION.processedMessageId,
      processedMessageCreatedAt:
        SENTINEL_CURSOR_POSITION.processedMessageCreatedAt,
      attempts: 0,
      nextAttemptAt: input.nextAttemptAt,
      lastErrorCode: null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: memoryExtractionCursors.threadId,
      set: { nextAttemptAt: input.nextAttemptAt, updatedAt: new Date() },
    });
}

/**
 * Hold the cursor where it is, bumping the failure `attempts` and the next
 * attempt time for a retryable failure. The position is left untouched; a
 * brand-new thread gets the sentinel.
 */
export async function holdCursor(
  executor: MemoryExecutor,
  input: {
    threadId: string;
    userId: string;
    attempts: number;
    nextAttemptAt: Date;
  },
): Promise<void> {
  await executor
    .insert(memoryExtractionCursors)
    .values({
      threadId: input.threadId,
      userId: input.userId,
      processedMessageId: SENTINEL_CURSOR_POSITION.processedMessageId,
      processedMessageCreatedAt:
        SENTINEL_CURSOR_POSITION.processedMessageCreatedAt,
      attempts: input.attempts,
      nextAttemptAt: input.nextAttemptAt,
      lastErrorCode: null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: memoryExtractionCursors.threadId,
      set: {
        attempts: input.attempts,
        nextAttemptAt: input.nextAttemptAt,
        updatedAt: new Date(),
      },
    });
}
