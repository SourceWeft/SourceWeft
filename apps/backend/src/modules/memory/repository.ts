import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { db, userMemories, userMemoryVersions } from "@sourceweft/db";
import type {
  Memory,
  MemoryOrigin,
  MemoryScope,
} from "@sourceweft/contracts/memory";

export type MemoryActor = {
  userId: string;
  teamId: string;
  workspaceId: string;
};

/** A row as drizzle returns it from `user_memories`. */
export type MemoryRow = typeof userMemories.$inferSelect;

/** The transaction handle drizzle passes to `db.transaction`. */
export type MemoryTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A client that may be the pool or an open transaction. */
export type MemoryExecutor = typeof db | MemoryTx;

/** Map a stored row to the shape the contract exposes. */
export function toMemory(row: MemoryRow): Memory {
  return {
    id: row.id,
    scope: row.scope,
    content: row.content,
    origin: row.origin,
    locked: row.locked,
    sourceThreadId: row.sourceThreadId ?? null,
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

/**
 * A row this actor may read or change: always their own, and for a workspace
 * memory, only from the workspace that holds it. A `user` memory follows the
 * person, so it is reachable from any workspace.
 */
export function accessibleWhere(actor: MemoryActor) {
  return and(
    eq(userMemories.userId, actor.userId),
    or(
      and(eq(userMemories.scope, "user"), isNull(userMemories.workspaceId)),
      and(
        eq(userMemories.scope, "workspace"),
        eq(userMemories.teamId, actor.teamId),
        eq(userMemories.workspaceId, actor.workspaceId),
      ),
    ),
  );
}

/** The predicate for one scope's rows belonging to this actor. */
export function scopeWhere(actor: MemoryActor, scope: MemoryScope) {
  if (scope === "user") {
    return and(
      eq(userMemories.userId, actor.userId),
      eq(userMemories.scope, "user"),
    );
  }
  return and(
    eq(userMemories.userId, actor.userId),
    eq(userMemories.scope, "workspace"),
    eq(userMemories.teamId, actor.teamId),
    eq(userMemories.workspaceId, actor.workspaceId),
  );
}

/**
 * Serialize all of a user's memory writes. Taken as the first statement in a
 * write transaction so the item and character counts are read behind a lock
 * that another concurrent save cannot pass until this one commits.
 */
export async function lockUserForWrite(tx: MemoryTx, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
}

/** One accessible, not-deleted row by id, or undefined. */
export async function findLiveById(
  executor: MemoryExecutor,
  actor: MemoryActor,
  id: string,
): Promise<MemoryRow | undefined> {
  const [row] = await executor
    .select()
    .from(userMemories)
    .where(
      and(
        eq(userMemories.id, id),
        accessibleWhere(actor),
        isNull(userMemories.deletedAt),
      ),
    )
    .limit(1);
  return row;
}

/** One accessible, soft-deleted row by id, or undefined. */
export async function findDeletedById(
  executor: MemoryExecutor,
  actor: MemoryActor,
  id: string,
): Promise<MemoryRow | undefined> {
  const [row] = await executor
    .select()
    .from(userMemories)
    .where(
      and(
        eq(userMemories.id, id),
        accessibleWhere(actor),
        isNotNull(userMemories.deletedAt),
      ),
    )
    .limit(1);
  return row;
}

/**
 * Every live row in one scope, optionally excluding one id (the row being
 * edited or restored, so it is not counted against its own replacement).
 */
export async function liveRowsInScope(
  executor: MemoryExecutor,
  actor: MemoryActor,
  scope: MemoryScope,
  excludeId: string | null,
): Promise<MemoryRow[]> {
  return executor
    .select()
    .from(userMemories)
    .where(
      and(
        scopeWhere(actor, scope),
        isNull(userMemories.deletedAt),
        excludeId ? ne(userMemories.id, excludeId) : undefined,
      ),
    );
}

/** Rows in one scope for a listing, newest-created last. */
export async function listRowsInScope(
  executor: MemoryExecutor,
  actor: MemoryActor,
  scope: MemoryScope,
  includeDeleted: boolean,
): Promise<MemoryRow[]> {
  return executor
    .select()
    .from(userMemories)
    .where(
      and(
        scopeWhere(actor, scope),
        includeDeleted ? undefined : isNull(userMemories.deletedAt),
      ),
    )
    .orderBy(asc(userMemories.createdAt), asc(userMemories.id));
}

/** The most recently replaced earlier content for a memory, or undefined. */
export async function latestVersion(
  executor: MemoryExecutor,
  memoryId: string,
): Promise<typeof userMemoryVersions.$inferSelect | undefined> {
  const [row] = await executor
    .select()
    .from(userMemoryVersions)
    .where(eq(userMemoryVersions.memoryId, memoryId))
    .orderBy(desc(userMemoryVersions.replacedAt), desc(userMemoryVersions.id))
    .limit(1);
  return row;
}

/**
 * Raise a memory's BYOK flag when a write carries BYOK provenance and the row
 * does not yet have it. Content is untouched, so a repeated (`unchanged`) save
 * still tightens provenance. Returns the current row either way.
 */
export async function raiseByokFlag(
  tx: MemoryTx,
  row: MemoryRow,
  incoming: boolean | undefined,
): Promise<MemoryRow> {
  if (!incoming || row.fromByok) return row;
  const [updated] = await tx
    .update(userMemories)
    .set({ fromByok: true })
    .where(eq(userMemories.id, row.id))
    .returning();
  return updated ?? row;
}

/**
 * Record the content a memory is being replaced away from, and return the new
 * version row's id so a caller can key an undo to this exact replacement.
 */
export async function recordVersion(
  tx: MemoryTx,
  input: { memoryId: string; content: string; replacedByOrigin: MemoryOrigin },
): Promise<string> {
  const id = randomUUID();
  await tx.insert(userMemoryVersions).values({
    id,
    memoryId: input.memoryId,
    content: input.content,
    replacedByOrigin: input.replacedByOrigin,
  });
  return id;
}

export { db, userMemories, userMemoryVersions };
