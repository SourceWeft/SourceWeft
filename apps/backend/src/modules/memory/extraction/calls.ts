/**
 * The daily-cap ledger: `memory_extraction_calls` records one row per model
 * call made, and `reserveExtractionCall` counts and records in a single
 * transaction under the per-user advisory lock so two concurrent runs cannot
 * both slip past the cap.
 */
import { randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { memoryExtractionCalls } from "@sourceweft/db";
import { db, lockUserForWrite, type MemoryTx } from "../repository";

export type ReserveExtractionCallInput = {
  userId: string;
  threadId: string;
  /** Start of the rolling window the cap counts over. */
  since: Date;
  limit: number;
  /** Injected for tests; production opens a real transaction. */
  runInTransaction?: <T>(fn: (tx: MemoryTx) => Promise<T>) => Promise<T>;
};

/**
 * Count the member's calls since `since`; if under `limit`, record one more and
 * return `allowed: true`. When the cap is reached, record nothing and return
 * the oldest counted call so the caller can defer until it ages out.
 */
export async function reserveExtractionCall(
  input: ReserveExtractionCallInput,
): Promise<{ allowed: boolean; oldest: Date | null }> {
  const runInTransaction =
    input.runInTransaction ?? ((fn) => db.transaction(fn));
  return runInTransaction(async (tx) => {
    await lockUserForWrite(tx, input.userId);
    const [row] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        // `.mapWith` applies the column's driver mapper, so the aggregate comes
        // back as a Date — node-postgres returns a raw `min(timestamptz)` as a
        // string, which would make `oldest.getTime()` throw at the call site.
        oldest: sql`min(${memoryExtractionCalls.createdAt})`.mapWith(
          memoryExtractionCalls.createdAt,
        ),
      })
      .from(memoryExtractionCalls)
      .where(
        and(
          eq(memoryExtractionCalls.userId, input.userId),
          gte(memoryExtractionCalls.createdAt, input.since),
        ),
      );
    if ((row?.count ?? 0) >= input.limit) {
      return { allowed: false, oldest: row?.oldest ?? null };
    }
    await tx.insert(memoryExtractionCalls).values({
      id: randomUUID(),
      userId: input.userId,
      threadId: input.threadId,
    });
    return { allowed: true, oldest: null };
  });
}
