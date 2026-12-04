/**
 * Applies the model's proposed memory operations in one transaction, re-checking
 * every one in code before it touches the database. The model is never trusted:
 * a quote it did not copy, a target it was not shown, a locked or deleted entry,
 * a duplicate, a credential, or an over-limit add are all dropped here.
 *
 * The writes and the cursor advance commit together, under the same per-user
 * advisory lock the memory service takes, and the cursor is re-read first: if a
 * concurrent run already advanced it, this one aborts without writing or
 * calling anything twice.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { threads, userSettings, workspaces } from "@sourceweft/db";
import { normalizeUserSettings } from "../../user-settings/settings";
import { containsSensitiveContent } from "../sensitive";
import {
  evaluateMemoryLimit,
  exceedsMemoryContentMax,
  memoryContentLength,
} from "../limits";
import { normalizeMemoryContent } from "../normalize";
import { type MemoryOperation, unescapeFromPrompt } from "./model";
import {
  accessibleWhere,
  db,
  findLiveById,
  liveRowsInScope,
  lockUserForWrite,
  type MemoryActor,
  type MemoryTx,
  recordVersion,
  userMemories,
} from "../repository";
import { advanceCursor, readCursorPosition } from "./cursor";
import type { ExtractionCursor } from "./input";

export type ApplyBatch = {
  threadId: string;
  /** The batch's user messages, for the evidence substring check. */
  userMessages: { id: string; text: string }[];
  /** Where the cursor advances to when the apply commits. */
  last: { id: string; createdAt: Date };
  /** The cursor position the batch was built against (the supersession guard). */
  cursorBefore: ExtractionCursor | null;
  /** The live memory ids that were shown to the model; update targets must be here. */
  inputMemoryIds: Set<string>;
};

export type ApplyResult = {
  added: number;
  updated: number;
  dropped: number;
  /** False when a concurrent run already advanced the cursor past this batch. */
  advanced: boolean;
};

const MIN_QUOTE_NON_WHITESPACE_CHARS = 4;

/**
 * Whether the quote carries at least four non-whitespace characters and is an
 * exact substring of the user message named by `messageId` in this batch. The
 * quote is first unescaped (the prompt escapes `<`, `>` and `&`, so the model's
 * copy may carry the escaped forms) before matching against the source text. An
 * assistant id, a message from another thread, or a fabricated quote all fail.
 */
export function evidenceSupports(
  operation: MemoryOperation,
  userMessages: { id: string; text: string }[],
): boolean {
  const quote = unescapeFromPrompt(operation.evidence.quote);
  const nonWhitespace = [...quote].filter(
    (character) => !/\s/.test(character),
  ).length;
  if (nonWhitespace < MIN_QUOTE_NON_WHITESPACE_CHARS) return false;
  const source = userMessages.find(
    (message) => message.id === operation.evidence.messageId,
  );
  if (!source) return false;
  return source.text.includes(quote);
}

/** Trim and strip NUL (`\u0000`) — Postgres text cannot store a NUL byte. */
function sanitizeAutoContent(raw: string): string {
  return raw.split("\u0000").join("").trim();
}

function cursorsEqual(
  a: ExtractionCursor | null,
  b: ExtractionCursor | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.messageId === b.messageId &&
    a.createdAt.getTime() === b.createdAt.getTime()
  );
}

/**
 * Re-check, inside the write transaction, that this batch may still be written:
 * the extraction floor has not moved past the batch's last message (a share
 * revoke or a visibility flip moves it), and the user, workspace and thread
 * switches plus auto-extract are all still on. The model call ran outside the
 * lock, so any of these can have changed since the batch was built; if so the
 * writes are dropped. Mirrors the eligibility switches, read from `tx`.
 */
async function extractionStillAllowed(
  tx: MemoryTx,
  actor: MemoryActor,
  batch: ApplyBatch,
): Promise<boolean> {
  const [threadRow] = await tx
    .select({
      memoryEnabled: threads.memoryEnabled,
      memoryExtractAfter: threads.memoryExtractAfter,
      workspaceMemoryEnabled: workspaces.memoryEnabled,
    })
    .from(threads)
    .innerJoin(workspaces, eq(workspaces.id, threads.workspaceId))
    .where(eq(threads.id, batch.threadId))
    .limit(1);
  if (!threadRow) return false;
  if (!threadRow.memoryEnabled || !threadRow.workspaceMemoryEnabled) {
    return false;
  }
  if (
    threadRow.memoryExtractAfter !== null &&
    threadRow.memoryExtractAfter.getTime() > batch.last.createdAt.getTime()
  ) {
    return false;
  }
  const [settingsRow] = await tx
    .select({ settings: userSettings.settings })
    .from(userSettings)
    .where(eq(userSettings.userId, actor.userId))
    .limit(1);
  const memory = normalizeUserSettings(settingsRow?.settings).memory;
  return memory.enabled && memory.autoExtract;
}

/**
 * Every content this actor already holds in this workspace or everywhere, live
 * and soft-deleted, normalized.
 */
async function normalizedKnownContents(
  tx: MemoryTx,
  actor: MemoryActor,
): Promise<Set<string>> {
  const rows = await tx
    .select({ content: userMemories.content })
    .from(userMemories)
    .where(accessibleWhere(actor));
  return new Set(rows.map((row) => normalizeMemoryContent(row.content)));
}

export type ApplyMemoryOperationsDeps = {
  runInTransaction?: <T>(fn: (tx: MemoryTx) => Promise<T>) => Promise<T>;
};

/**
 * Apply the operations and advance the cursor, atomically. Returns the counts
 * and whether the cursor moved (false means a concurrent run got there first).
 */
export async function applyMemoryOperations(
  actor: MemoryActor,
  batch: ApplyBatch,
  operations: MemoryOperation[],
  deps: ApplyMemoryOperationsDeps = {},
): Promise<ApplyResult> {
  const runInTransaction =
    deps.runInTransaction ?? ((fn) => db.transaction(fn));

  return runInTransaction(async (tx) => {
    await lockUserForWrite(tx, actor.userId);

    // Re-read the cursor under the lock; if someone else advanced it since the
    // batch was built, abort without writing or advancing.
    const current = await readCursorPosition(tx, batch.threadId);
    if (!cursorsEqual(current, batch.cursorBefore)) {
      return {
        added: 0,
        updated: 0,
        dropped: operations.length,
        advanced: false,
      };
    }

    // The model call ran outside the lock; re-check the floor and the switches
    // in the transaction, and drop the writes if the chat is no longer eligible.
    if (!(await extractionStillAllowed(tx, actor, batch))) {
      return {
        added: 0,
        updated: 0,
        dropped: operations.length,
        advanced: false,
      };
    }

    const existingContents = await normalizedKnownContents(tx, actor);
    let added = 0;
    let updated = 0;

    for (const operation of operations) {
      if (!evidenceSupports(operation, batch.userMessages)) continue;
      // Auto-written content is trimmed, NUL-stripped, dropped when empty after
      // normalization, and capped at the per-item character limit (500).
      const content = sanitizeAutoContent(operation.content);
      const normalized = normalizeMemoryContent(content);
      if (normalized.length === 0) continue;
      if (exceedsMemoryContentMax(content)) continue;
      if (containsSensitiveContent(content)) continue;

      if (operation.op === "add") {
        // A fact already stored or recently removed (in any provenance) is not
        // added again.
        if (existingContents.has(normalized)) continue;
        const liveRows = await liveRowsInScope(tx, actor, "workspace", null);
        const decision = evaluateMemoryLimit({
          scope: "workspace",
          existingLengths: liveRows.map((row) =>
            memoryContentLength(row.content),
          ),
          newLength: memoryContentLength(content),
        });
        if (!decision.ok) continue;

        await tx.insert(userMemories).values({
          id: randomUUID(),
          userId: actor.userId,
          scope: "workspace",
          teamId: actor.teamId,
          workspaceId: actor.workspaceId,
          content,
          origin: "auto",
          locked: false,
          fromByok: false,
          sourceThreadId: batch.threadId,
          sourceMessageId: operation.evidence.messageId,
        });
        existingContents.add(normalized);
        added += 1;
        continue;
      }

      // update
      if (!batch.inputMemoryIds.has(operation.id)) continue;
      const target = await findLiveById(tx, actor, operation.id);
      if (!target) continue; // deleted, another workspace's, or unknown
      if (target.scope !== "workspace") continue; // auto manages workspace only
      if (target.locked) continue; // auto cannot rewrite a hand-owned memory
      if (normalizeMemoryContent(target.content) === normalized) continue; // no change
      // The new content must not duplicate another live or recently-removed
      // entry: an update may not revive deleted text or collide with a sibling.
      if (existingContents.has(normalized)) continue;

      // `liveRowsInScope` already excludes the row being edited.
      const liveRows = await liveRowsInScope(tx, actor, "workspace", target.id);
      const decision = evaluateMemoryLimit({
        scope: "workspace",
        existingLengths: liveRows.map((row) =>
          memoryContentLength(row.content),
        ),
        newLength: memoryContentLength(content),
      });
      if (!decision.ok) continue;

      await recordVersion(tx, {
        memoryId: target.id,
        content: target.content,
        replacedByOrigin: "auto",
      });
      await tx
        .update(userMemories)
        .set({ content, updatedAt: new Date() })
        .where(
          and(eq(userMemories.id, target.id), isNull(userMemories.deletedAt)),
        );
      existingContents.add(normalized);
      updated += 1;
    }

    await advanceCursor(tx, {
      threadId: batch.threadId,
      userId: actor.userId,
      last: batch.last,
    });

    return {
      added,
      updated,
      dropped: operations.length - added - updated,
      advanced: true,
    };
  });
}
