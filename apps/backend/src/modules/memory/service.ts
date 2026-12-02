import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type {
  Memory,
  MemoryOrigin,
  MemoryScope,
} from "@sourceweft/contracts/memory";
import {
  evaluateMemoryLimit,
  exceedsMemoryContentMax,
  memoryContentLength,
} from "./limits";
import { normalizeMemoryContent } from "./normalize";
import { nextFromByok } from "./byok";
import { bumpMemoryExtractAfter } from "./extract-after";
import { containsSensitiveContent } from "./sensitive";
import {
  accessibleWhere,
  db,
  findDeletedById,
  findLiveById,
  latestVersion,
  listRowsInScope,
  liveRowsInScope,
  lockUserForWrite,
  type MemoryActor,
  type MemoryRow,
  type MemoryTx,
  raiseByokFlag,
  recordVersion,
  toMemory,
  userMemories,
} from "./repository";

export type { MemoryActor } from "./repository";

export type MemoryWriteError =
  | "LIMIT"
  | "SENSITIVE"
  | "NOT_FOUND"
  | "TOO_LONG"
  | "LOCKED"
  // Content that is empty, blank, or only punctuation once normalized.
  | "EMPTY"
  // A guarded revert whose target version is no longer the memory's latest,
  // because a later edit has moved it on.
  | "STALE";

export type SaveMemoryInput = {
  content: string;
  scope: MemoryScope;
  id?: string;
  origin: MemoryOrigin;
  sourceThreadId?: string;
  sourceMessageId?: string;
  fromByok?: boolean;
};

export type UpdateMemoryInput = {
  content?: string;
  scope?: MemoryScope;
  origin: MemoryOrigin;
};

/** Why a restore or revert did nothing. */
export type MemoryChangeResult =
  { ok: true } | { ok: false; code: "NOT_FOUND" | "LIMIT" | "STALE" };

export type SaveMemoryResult =
  | { ok: true; action: "added" | "unchanged"; memory: Memory }
  | {
      ok: true;
      action: "updated";
      memory: Memory;
      // The version row this call wrote (the content it replaced), or null when
      // only the scope moved. An undo reverts content only when this is set,
      // and keys the revert to this exact version.
      versionId: string | null;
      // The scope the memory was in before this call, so an undo can move it
      // back when the scope changed.
      previousScope: MemoryScope;
    }
  | { ok: false; code: MemoryWriteError };

/** Characters of the live rows in a scope, with one row excluded. */
function lengthsExcluding(rows: MemoryRow[]): number[] {
  return rows.map((row) => memoryContentLength(row.content));
}

/** Add a brand-new memory. Repeating stored content is a no-op. */
async function addMemory(
  tx: MemoryTx,
  actor: MemoryActor,
  input: SaveMemoryInput,
  content: string,
  normalized: string,
): Promise<SaveMemoryResult> {
  const scope = input.scope;
  const rows = await liveRowsInScope(tx, actor, scope, null);

  // A save that repeats what is already stored — including a retried or
  // replayed tool call — returns the existing memory rather than a duplicate.
  const duplicate = rows.find(
    (row) => normalizeMemoryContent(row.content) === normalized,
  );
  if (duplicate) {
    // A repeated save still tightens BYOK provenance even though the content
    // is unchanged, so BYOK content can never be downgraded by a replay.
    const row = await raiseByokFlag(tx, duplicate, input.fromByok);
    return { ok: true, action: "unchanged", memory: toMemory(row) };
  }

  const decision = evaluateMemoryLimit({
    scope,
    existingLengths: lengthsExcluding(rows),
    newLength: memoryContentLength(content),
  });
  if (!decision.ok) return { ok: false, code: "LIMIT" };

  const [row] = await tx
    .insert(userMemories)
    .values({
      id: randomUUID(),
      userId: actor.userId,
      scope,
      teamId: scope === "workspace" ? actor.teamId : null,
      workspaceId: scope === "workspace" ? actor.workspaceId : null,
      content,
      origin: input.origin,
      // A hand-written memory is locked so automatic extraction cannot rewrite
      // it; tool and auto memories stay editable.
      locked: input.origin === "manual",
      fromByok: input.fromByok ?? false,
      sourceThreadId: input.sourceThreadId ?? null,
      sourceMessageId: input.sourceMessageId ?? null,
    })
    .returning();
  return { ok: true, action: "added", memory: toMemory(row!) };
}

/** Edit an existing memory addressed by id. */
async function editMemory(
  tx: MemoryTx,
  actor: MemoryActor,
  input: SaveMemoryInput,
  content: string,
  normalized: string,
): Promise<SaveMemoryResult> {
  const existing = await findLiveById(tx, actor, input.id!);
  // Unknown, another person's, another workspace's, or already-deleted id.
  if (!existing) return { ok: false, code: "NOT_FOUND" };

  // Only automatic extraction is kept out of a locked memory; a person or a
  // tool may still edit it, and it stays locked.
  if (existing.locked && input.origin === "auto") {
    return { ok: false, code: "LOCKED" };
  }

  const scope = input.scope;
  const sameScope = scope === existing.scope;
  // A hand edit is saved whenever the raw text changes, even when only case,
  // punctuation or spacing differs: the person is fixing exactly that, so
  // "likes tea" → "Likes tea." must stick rather than report "unchanged". Tool
  // and auto saves keep deduping on the normalized form, as adds do.
  const sameContent =
    input.origin === "manual"
      ? existing.content === content
      : normalizeMemoryContent(existing.content) === normalized;
  if (sameScope && sameContent) {
    const row = await raiseByokFlag(tx, existing, input.fromByok);
    return { ok: true, action: "unchanged", memory: toMemory(row) };
  }

  // Changing scope is checked against the limits of the scope it moves into.
  const rows = await liveRowsInScope(tx, actor, scope, existing.id);
  const decision = evaluateMemoryLimit({
    scope,
    existingLengths: lengthsExcluding(rows),
    newLength: memoryContentLength(content),
  });
  if (!decision.ok) return { ok: false, code: "LIMIT" };

  // A move that leaves the text alone records no version, so a later revert
  // still reaches the text that was there before — and so an undo of the move
  // knows to move the scope back rather than revert to unrelated older text.
  const versionId =
    existing.content !== content
      ? await recordVersion(tx, {
          memoryId: existing.id,
          content: existing.content,
          replacedByOrigin: input.origin,
        })
      : null;

  const [row] = await tx
    .update(userMemories)
    .set({
      content,
      scope,
      teamId: scope === "workspace" ? actor.teamId : null,
      workspaceId: scope === "workspace" ? actor.workspaceId : null,
      // A hand edit adopts the memory and locks it; a tool or auto edit leaves
      // the memory's origin and lock as they were.
      origin: input.origin === "manual" ? "manual" : existing.origin,
      locked: existing.locked || input.origin === "manual",
      // BYOK provenance only ever rises; an edit can raise it but never clear it.
      fromByok: nextFromByok(existing.fromByok, input.fromByok),
      updatedAt: new Date(),
    })
    .where(eq(userMemories.id, existing.id))
    .returning();
  return {
    ok: true,
    action: "updated",
    memory: toMemory(row!),
    versionId,
    previousScope: existing.scope,
  };
}

/**
 * Store a memory for a person. Rejects content that is too long or holds a
 * credential before any write, then, under the per-user lock, either updates
 * the memory named by `id` or adds a new one, enforcing the scope's item and
 * character limits. An `id` that does not resolve to one of the caller's own
 * live memories is `NOT_FOUND`.
 */
export async function saveMemory(
  actor: MemoryActor,
  input: SaveMemoryInput,
): Promise<SaveMemoryResult> {
  const content = input.content.trim();
  const normalized = normalizeMemoryContent(content);
  // Empty, blank, or punctuation-only content normalizes away to nothing; there
  // is no memory to store, so refuse it before any write.
  if (normalized.length === 0) return { ok: false, code: "EMPTY" };
  if (exceedsMemoryContentMax(content)) return { ok: false, code: "TOO_LONG" };
  if (containsSensitiveContent(content))
    return { ok: false, code: "SENSITIVE" };

  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);
    return input.id
      ? editMemory(tx, actor, input, content, normalized)
      : addMemory(tx, actor, input, content, normalized);
  });
}

/**
 * Change a memory's content, scope, or both, keeping whichever is not given.
 * Only new content is checked for length and credentials.
 */
export async function updateMemory(
  actor: MemoryActor,
  id: string,
  patch: UpdateMemoryInput,
): Promise<SaveMemoryResult> {
  const given = patch.content?.trim();
  if (given !== undefined) {
    if (normalizeMemoryContent(given).length === 0)
      return { ok: false, code: "EMPTY" };
    if (exceedsMemoryContentMax(given)) return { ok: false, code: "TOO_LONG" };
    if (containsSensitiveContent(given))
      return { ok: false, code: "SENSITIVE" };
  }

  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);
    const existing = await findLiveById(tx, actor, id);
    if (!existing) return { ok: false, code: "NOT_FOUND" };
    const content = given ?? existing.content;
    return editMemory(
      tx,
      actor,
      {
        id,
        content,
        scope: patch.scope ?? existing.scope,
        origin: patch.origin,
      },
      content,
      normalizeMemoryContent(content),
    );
  });
}

/** Both scopes of a person's memories, newest-created last. */
export async function listMemories(
  actor: MemoryActor,
  opts?: { includeDeleted?: boolean },
): Promise<{ user: Memory[]; workspace: Memory[] }> {
  const includeDeleted = opts?.includeDeleted ?? false;
  const [user, workspace] = await Promise.all([
    listRowsInScope(db, actor, "user", includeDeleted),
    listRowsInScope(db, actor, "workspace", includeDeleted),
  ]);
  return { user: user.map(toMemory), workspace: workspace.map(toMemory) };
}

/** Soft-delete a memory. Returns false when it is not the caller's to delete. */
export async function forgetMemory(
  actor: MemoryActor,
  id: string,
): Promise<boolean> {
  const now = new Date();
  const result = await db
    .update(userMemories)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(userMemories.id, id),
        accessibleWhere(actor),
        isNull(userMemories.deletedAt),
      ),
    )
    .returning({ id: userMemories.id });
  return result.length > 0;
}

/**
 * Bring a soft-deleted memory back. Subject to the scope's limits, as if it
 * were being added again, so a restore can fail when the scope has since
 * filled.
 */
export async function restoreMemory(
  actor: MemoryActor,
  id: string,
): Promise<MemoryChangeResult> {
  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);
    const row = await findDeletedById(tx, actor, id);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const rows = await liveRowsInScope(tx, actor, row.scope, row.id);
    const decision = evaluateMemoryLimit({
      scope: row.scope,
      existingLengths: lengthsExcluding(rows),
      newLength: memoryContentLength(row.content),
    });
    if (!decision.ok) return { ok: false, code: "LIMIT" };
    await tx
      .update(userMemories)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(userMemories.id, row.id));
    return { ok: true };
  });
}

/**
 * Restore a memory's most recent earlier content. The content being replaced
 * is itself recorded as a version first, so a revert can be reverted.
 *
 * When `expectedVersionId` is given, the revert only proceeds if that version
 * is still the memory's latest: a chat-card undo carries the id of the version
 * its own edit wrote, so once a later edit has moved the memory on the undo
 * refuses (`STALE`) rather than silently restoring the unrelated newer text.
 */
export async function revertMemory(
  actor: MemoryActor,
  id: string,
  expectedVersionId?: string,
): Promise<MemoryChangeResult> {
  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);
    const row = await findLiveById(tx, actor, id);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const version = await latestVersion(tx, row.id);
    if (!version) return { ok: false, code: "NOT_FOUND" };
    if (expectedVersionId !== undefined && version.id !== expectedVersionId) {
      return { ok: false, code: "STALE" };
    }

    const rows = await liveRowsInScope(tx, actor, row.scope, row.id);
    const decision = evaluateMemoryLimit({
      scope: row.scope,
      existingLengths: lengthsExcluding(rows),
      newLength: memoryContentLength(version.content),
    });
    if (!decision.ok) return { ok: false, code: "LIMIT" };

    await recordVersion(tx, {
      memoryId: row.id,
      content: row.content,
      replacedByOrigin: row.origin,
    });
    await tx
      .update(userMemories)
      .set({ content: version.content, updatedAt: new Date() })
      .where(eq(userMemories.id, row.id));
    return { ok: true };
  });
}

/**
 * Permanently remove both scopes of a person's memories. Returns the count.
 * Taken under the same per-user write lock as every save, so a save that is
 * mid-flight cannot slip a new memory past a concurrent clear.
 */
export async function clearMemories(actor: MemoryActor): Promise<number> {
  return db.transaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);
    const result = await tx
      .delete(userMemories)
      .where(accessibleWhere(actor))
      .returning({ id: userMemories.id });
    // Chats up to now must not feed the memories back in on the next sweep.
    await bumpMemoryExtractAfter(
      { userId: actor.userId, workspaceId: actor.workspaceId },
      tx,
    );
    return result.length;
  });
}
