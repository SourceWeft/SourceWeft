import { and, eq, sql } from "drizzle-orm";
import { db, threads } from "@sourceweft/db";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type MemoryExtractAfterWhere = {
  /** The chats this person created. */
  userId?: string;
  /** Every chat in one workspace, whoever created it. */
  workspaceId?: string;
  threadId?: string;
};

/**
 * Moves `threads.memory_extract_after` to now for the matching chats, so
 * automatic extraction never reads what was said while memory was off, while a
 * chat was shared, or before memories were cleared. Call it whenever a memory
 * switch goes from off to on, when a chat returns to private, when a share link
 * is revoked, and after clearing memories. At least one filter is required: an
 * empty one would touch every chat.
 *
 * The timestamp is the database clock (`now()`), the same clock the column
 * default and the thread toggles use, so every floor is set on one clock.
 */
export async function bumpMemoryExtractAfter(
  where: MemoryExtractAfterWhere,
  executor: Executor = db,
): Promise<void> {
  const filters = [
    where.userId !== undefined
      ? eq(threads.createdBy, where.userId)
      : undefined,
    where.workspaceId !== undefined
      ? eq(threads.workspaceId, where.workspaceId)
      : undefined,
    where.threadId !== undefined ? eq(threads.id, where.threadId) : undefined,
  ].filter((filter) => filter !== undefined);
  if (filters.length === 0) {
    throw new Error("bumpMemoryExtractAfter needs at least one filter");
  }
  await executor
    .update(threads)
    .set({ memoryExtractAfter: sql`now()` })
    .where(and(...filters));
}
