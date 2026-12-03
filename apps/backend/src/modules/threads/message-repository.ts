import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import { db, messages, threads } from "@sourceweft/db";
import { logger } from "../../shared/logger";
import { publishThreadEvent } from "../../shared/notify-hub";
import {
  deleteChatActivityForMessage,
  recordChatActivity,
} from "../chat-activity";
import { canApplyReasoningWrite } from "./turn/reasoning-state";
import type { MessageRecord, MessageRole } from "../content/types";
import {
  mergeCommittedArtifactRenderBlocks,
  mergeCommittedArtifactToolCalls,
} from "./render-block-projection";

type MessageRow = typeof messages.$inferSelect;
type MessageInclude = {
  citations: boolean;
  contentJson: boolean;
  metadata: boolean;
};

const fullMessageInclude: MessageInclude = {
  citations: true,
  contentJson: true,
  metadata: true,
};

function trimMetadata(
  metadata: Record<string, unknown>,
  include: MessageInclude,
): Record<string, unknown> {
  if (include.metadata) {
    return metadata;
  }
  const trimmed: Record<string, unknown> = {};
  for (const key of [
    "effectiveMentionedSourceIds",
    "effectiveSourceIds",
    "mentionedSourceIds",
    "sourceIds",
    "turnId",
  ]) {
    if (key in metadata) {
      trimmed[key] = metadata[key];
    }
  }
  if (include.citations && "retrieval" in metadata) {
    trimmed.retrieval = metadata.retrieval;
  }
  return trimmed;
}

function mapMessage(
  row: MessageRow,
  include: MessageInclude = fullMessageInclude,
): MessageRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    workspaceId: row.workspaceId,
    threadId: row.threadId,
    parentMessageId: row.parentMessageId,
    role: row.role,
    content: row.content,
    createdBy: row.createdBy,
    model: row.model,
    creditsConsumed: row.creditsConsumed,
    contentJson: include.contentJson ? (row.contentJson ?? {}) : {},
    metadata: trimMetadata(row.metadata ?? {}, include),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createMessageRecord(input: {
  id?: string;
  teamId: string;
  workspaceId: string;
  threadId: string;
  parentMessageId?: string | null;
  role: MessageRole;
  content: string;
  contentJson?: Record<string, unknown>;
  createdBy?: string | null;
  model?: string | null;
  creditsConsumed?: number | null;
  metadata?: Record<string, unknown>;
  /**
   * A person sent this message: keep a content-free record of it for usage
   * statistics. Leave unset for anything the system writes.
   */
  recordActivity?: boolean;
}) {
  const id = input.id ?? randomUUID();
  const createdAt = new Date();
  const message = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(messages)
      .values({
        id,
        teamId: input.teamId,
        workspaceId: input.workspaceId,
        threadId: input.threadId,
        parentMessageId: input.parentMessageId ?? null,
        role: input.role,
        content: input.content,
        contentJson: input.contentJson ?? {},
        createdBy: input.createdBy ?? null,
        model: input.model ?? null,
        creditsConsumed: input.creditsConsumed ?? null,
        metadata: input.metadata ?? {},
        createdAt,
      })
      .returning();

    if (!row) {
      throw new Error("Failed to create message");
    }

    const [thread] = await tx
      .update(threads)
      .set({
        lastMessageAt: sql`greatest(coalesce(${threads.lastMessageAt}, ${createdAt}), ${createdAt})`,
        updatedAt: sql`greatest(${threads.updatedAt}, ${createdAt})`,
      })
      .where(
        and(
          eq(threads.id, input.threadId),
          eq(threads.teamId, input.teamId),
          eq(threads.workspaceId, input.workspaceId),
        ),
      )
      .returning({ origin: threads.origin });

    if (input.recordActivity && input.role === "user" && input.createdBy) {
      if (!thread) {
        throw new Error("Failed to find the message's thread");
      }
      await recordChatActivity(tx, {
        messageId: id,
        userId: input.createdBy,
        threadId: input.threadId,
        teamId: input.teamId,
        workspaceId: input.workspaceId,
        threadOrigin: thread.origin,
        sentAt: createdAt,
      });
    }

    return mapMessage(row);
  });

  // Emit AFTER commit (not inside the tx) so a rolled-back insert never signals.
  // Only user messages: the assistant message starts as an empty placeholder and
  // is signaled instead by `run_finished` once the turn is durable.
  if (message.role === "user") {
    void publishThreadEvent({
      threadId: message.threadId,
      workspaceId: message.workspaceId,
      kind: "message_created",
      messageId: message.id,
      role: "user",
      ...(message.createdBy ? { actorUserId: message.createdBy } : {}),
    }).catch((error) => {
      logger.warn("Failed to publish thread message event", {
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  return message;
}

export async function listMessageRecordsByThread(input: {
  include?: MessageInclude;
  teamId: string;
  workspaceId: string;
  threadId: string;
}) {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.teamId, input.teamId),
        eq(messages.workspaceId, input.workspaceId),
        eq(messages.threadId, input.threadId),
      ),
    )
    .orderBy(asc(messages.createdAt));

  return rows.map((row) => mapMessage(row, input.include));
}

function encodeMessageCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id }),
    "utf8",
  ).toString("base64url");
}

/**
 * Page a thread's messages. `before` pages backward (older, the default UI
 * pagination); `after` pages forward (strictly newer, ascending) and is what
 * the live-collaboration reconcile-on-connect uses to drain messages missed
 * while the room SSE was down. The `(createdAt, id)` tuple is a stable total
 * order — message `id` is a random UUID and must never be treated as
 * time-sortable on its own. If both cursors are given, `after` wins.
 */
export async function listMessageRecordPageByThread(input: {
  include?: MessageInclude;
  teamId: string;
  workspaceId: string;
  threadId: string;
  before?: { createdAt: Date; id: string } | null;
  after?: { createdAt: Date; id: string } | null;
  limit: number;
}) {
  const forward = Boolean(input.after);
  const cursor = input.after ?? input.before ?? null;

  const conditions = [
    eq(messages.teamId, input.teamId),
    eq(messages.workspaceId, input.workspaceId),
    eq(messages.threadId, input.threadId),
    cursor
      ? forward
        ? or(
            gt(messages.createdAt, cursor.createdAt),
            and(
              eq(messages.createdAt, cursor.createdAt),
              gt(messages.id, cursor.id),
            ),
          )
        : or(
            lt(messages.createdAt, cursor.createdAt),
            and(
              eq(messages.createdAt, cursor.createdAt),
              lt(messages.id, cursor.id),
            ),
          )
      : undefined,
  ].filter((condition): condition is NonNullable<typeof condition> =>
    Boolean(condition),
  );

  const rows = await db
    .select()
    .from(messages)
    .where(and(...conditions))
    .orderBy(
      forward ? asc(messages.createdAt) : desc(messages.createdAt),
      forward ? asc(messages.id) : desc(messages.id),
    )
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const pageRows = rows.slice(0, input.limit);
  // The cursor must be the last row we actually deliver, NOT the has-more probe
  // row at index `limit`: the strict gt/lt predicate would skip the probe row on
  // the next page and it would be lost at every boundary. Capture it before the
  // in-place reverse below mutates pageRows.
  const boundaryRow = hasMore ? (pageRows[pageRows.length - 1] ?? null) : null;

  // Both directions return items in ascending (chronological) order; backward
  // mode fetched descending, so it reverses.
  const orderedRows = forward ? pageRows : pageRows.reverse();

  return {
    items: orderedRows.map((row) => mapMessage(row, input.include)),
    nextCursor: boundaryRow ? encodeMessageCursor(boundaryRow) : null,
  };
}

export async function findMessageRecord(input: {
  teamId: string;
  workspaceId: string;
  messageId: string;
}) {
  const [row] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.id, input.messageId),
        eq(messages.teamId, input.teamId),
        eq(messages.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);

  return row ? mapMessage(row) : null;
}

export async function updateMessageMetadataRecord(input: {
  teamId: string;
  workspaceId: string;
  threadId: string;
  messageId: string;
  metadata: Record<string, unknown>;
}) {
  const row = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, input.messageId),
          eq(messages.teamId, input.teamId),
          eq(messages.workspaceId, input.workspaceId),
          eq(messages.threadId, input.threadId),
        ),
      )
      .for("update")
      .limit(1);
    if (!current) {
      return null;
    }
    if (!canApplyReasoningWrite(current.metadata ?? {}, input.metadata)) {
      return current;
    }
    const renderBlocks = mergeCommittedArtifactRenderBlocks({
      incoming: Array.isArray(input.metadata.renderBlocks)
        ? input.metadata.renderBlocks
        : undefined,
      authoritative: [
        Array.isArray(current.metadata?.renderBlocks)
          ? current.metadata.renderBlocks
          : undefined,
      ],
    });
    const toolCalls = mergeCommittedArtifactToolCalls({
      incoming: Array.isArray(input.metadata.toolCalls)
        ? input.metadata.toolCalls
        : undefined,
      authoritative: [
        {
          toolCalls: Array.isArray(current.metadata?.toolCalls)
            ? current.metadata.toolCalls
            : undefined,
          renderBlocks: Array.isArray(current.metadata?.renderBlocks)
            ? current.metadata.renderBlocks
            : undefined,
        },
      ],
    });
    const [updated] = await tx
      .update(messages)
      .set({
        metadata: {
          ...input.metadata,
          ...(input.metadata.reasoningWrite === undefined &&
          current.metadata?.reasoningWrite
            ? {
                reasoning: current.metadata.reasoning,
                reasoningWrite: current.metadata.reasoningWrite,
              }
            : {}),
          ...(renderBlocks ? { renderBlocks } : {}),
          ...(toolCalls ? { toolCalls } : {}),
        },
      })
      .where(eq(messages.id, current.id))
      .returning();
    return updated ?? null;
  });

  return row ? mapMessage(row) : null;
}

type MessageWriteScope = {
  teamId: string;
  workspaceId: string;
  threadId: string;
  messageId: string;
};

type MessageWriteFields = {
  content?: string;
  contentJson?: Record<string, unknown>;
  model?: string | null;
  creditsConsumed?: number | null;
  metadata?: Record<string, unknown>;
};

type MessageProjection = (
  current: MessageRecord,
) => MessageWriteFields & { metadata: Record<string, unknown> };

export function updateMessageRecord(
  input: MessageWriteScope & MessageWriteFields,
) {
  return writeMessageRecord(input);
}

/** Host-only projection under the existing row lock; no unused full-row return. */
export async function persistMessageProjection(
  input: MessageWriteScope & {
    project: MessageProjection;
  },
): Promise<void> {
  await writeMessageRecord(input, input.project, false);
}

function messageWriteSet(input: MessageWriteFields) {
  const set: Partial<typeof messages.$inferInsert> = {};
  if (input.content !== undefined) {
    set.content = input.content;
  }
  if (input.contentJson !== undefined) {
    set.contentJson = input.contentJson;
  }
  if (input.model !== undefined) {
    set.model = input.model;
  }
  if (input.creditsConsumed !== undefined) {
    set.creditsConsumed = input.creditsConsumed;
  }
  if (input.metadata !== undefined) {
    set.metadata = input.metadata;
  }

  return set;
}

async function writeMessageRecord(
  input: MessageWriteScope & MessageWriteFields,
  project?: MessageProjection,
  returnRecord = true,
): Promise<MessageRecord | null> {
  const set = messageWriteSet(input);
  if (!project && Object.keys(set).length === 0) {
    return returnRecord ? findMessageRecord(input) : null;
  }
  const row =
    input.metadata === undefined && !project
      ? (
          await db
            .update(messages)
            .set(set)
            .where(
              and(
                eq(messages.id, input.messageId),
                eq(messages.teamId, input.teamId),
                eq(messages.workspaceId, input.workspaceId),
                eq(messages.threadId, input.threadId),
              ),
            )
            .returning()
        )[0]
      : await db.transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.id, input.messageId),
                eq(messages.teamId, input.teamId),
                eq(messages.workspaceId, input.workspaceId),
                eq(messages.threadId, input.threadId),
              ),
            )
            .for("update")
            .limit(1);
          if (!current) return null;
          // Construct the snapshot from the same locked authority that guards
          // the write; never substitute an unlocked pre-read or cached metadata.
          const fields = project ? project(mapMessage(current)) : input;
          const metadata = fields.metadata!;
          if (!canApplyReasoningWrite(current.metadata ?? {}, metadata)) {
            return returnRecord ? current : null;
          }
          const renderBlocks = mergeCommittedArtifactRenderBlocks({
            incoming: Array.isArray(metadata.renderBlocks)
              ? metadata.renderBlocks
              : undefined,
            authoritative: [
              Array.isArray(current.metadata?.renderBlocks)
                ? current.metadata.renderBlocks
                : undefined,
            ],
          });
          const toolCalls = mergeCommittedArtifactToolCalls({
            incoming: Array.isArray(metadata.toolCalls)
              ? metadata.toolCalls
              : undefined,
            authoritative: [
              {
                toolCalls: Array.isArray(current.metadata?.toolCalls)
                  ? current.metadata.toolCalls
                  : undefined,
                renderBlocks: Array.isArray(current.metadata?.renderBlocks)
                  ? current.metadata.renderBlocks
                  : undefined,
              },
            ],
          });
          const mutation = tx
            .update(messages)
            .set({
              ...(project ? messageWriteSet(fields) : set),
              metadata: {
                ...metadata,
                ...(metadata.reasoningWrite === undefined &&
                current.metadata?.reasoningWrite
                  ? {
                      reasoning: current.metadata.reasoning,
                      reasoningWrite: current.metadata.reasoningWrite,
                    }
                  : {}),
                ...(renderBlocks ? { renderBlocks } : {}),
                ...(toolCalls ? { toolCalls } : {}),
              },
            })
            .where(eq(messages.id, current.id));
          if (!returnRecord) {
            await mutation;
            return null;
          }
          const [updated] = await mutation.returning();
          return updated ?? null;
        });
  return row ? mapMessage(row) : null;
}

export async function deleteMessageRecord(input: {
  teamId: string;
  workspaceId: string;
  threadId: string;
  messageId: string;
}) {
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(messages)
      .where(
        and(
          eq(messages.id, input.messageId),
          eq(messages.teamId, input.teamId),
          eq(messages.workspaceId, input.workspaceId),
          eq(messages.threadId, input.threadId),
        ),
      )
      .returning({ id: messages.id });
    // This takes a message back, unlike deleting a chat: its record goes too.
    if (deleted.length > 0) {
      await deleteChatActivityForMessage(tx, input.messageId);
    }
  });
}
