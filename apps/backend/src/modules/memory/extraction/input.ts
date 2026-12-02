/**
 * Builds the batch of chat text an extraction call reads: the user messages
 * after the cursor and the truncated assistant replies that give them context.
 *
 * Everything here is privacy-critical. The text of a member's private chat is
 * about to be sent to a platform-paid model, so this module is deliberately
 * narrow about what leaves the thread:
 *
 * - only the member's own `user` and `assistant` messages, never tool results,
 *   tool-call arguments, web pages or document content (those live in
 *   `contentJson`/`metadata`, which is never read here — only `content`);
 * - never a reply that is still being written (the active run's assistant
 *   message and anything after it are cut off, so the cursor cannot pass a
 *   half-written turn);
 * - error turns and empty placeholders are dropped;
 * - user text is capped at 4000 characters and assistant excerpts at 500, with
 *   citation markers stripped.
 *
 * The selection is a pure function (`selectExtractionBatch`) so every rule is
 * unit-testable without a database.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  chatThreadRuns,
  db,
  memoryExtractionCursors,
  messages,
  threads,
} from "@sourceweft/db";
import type { MessageRecord } from "../../content/types";
import { collapseSupersededMessages } from "../../threads/turn/superseded-messages";
import {
  type LlmExecutionMode,
  readLlmExecutionMode,
} from "../execution-mode";

/** At most this many messages after the cursor feed one extraction call. */
export const MAX_BATCH_MESSAGES = 30;
/** User messages are truncated to this many code points. */
export const USER_MESSAGE_MAX_CHARS = 4000;
/** Assistant excerpts are truncated to this many code points. */
export const ASSISTANT_EXCERPT_MAX_CHARS = 500;

/** The runs whose assistant reply is still being written (or awaiting input). */
const ACTIVE_RUN_STATUSES = [
  "queued",
  "running",
  "cancel_requested",
  "waiting_for_approval",
] as const;

/**
 * Inline citation markers an assistant writes, e.g. `[citation:c3]` or the
 * full-width `【citation:c3】`. Mirrors the pattern in
 * `threads/agent/turn/citations.ts`; stripped so a memory never quotes one.
 */
const CITATION_MARKER_PATTERN =
  /\s*[[【]citation:\s*[\w:-]+(?:\s*,\s*[\w:-]+)*\s*[\]】]/g;

export type ExtractionCursor = { messageId: string; createdAt: Date };

export type ExtractionUserMessage = {
  id: string;
  createdAt: string;
  text: string;
};

export type ExtractionAssistantExcerpt = {
  id: string;
  text: string;
};

export type ExtractionBatch = {
  userMessages: ExtractionUserMessage[];
  assistantExcerpts: ExtractionAssistantExcerpt[];
  /** The last message the batch covers; the cursor advances to here. */
  last: { id: string; createdAt: Date };
  /**
   * True when any user turn in the window used a member's own provider (BYOK)
   * or carries no execution marker. Such a batch is never sent to the platform
   * model; the run skips it and advances the cursor.
   */
  byok: boolean;
  /** The cursor the batch was built against, for the apply transaction's guard. */
  cursorBefore: ExtractionCursor | null;
};

function truncate(text: string, maxChars: number): string {
  const points = [...text];
  return points.length <= maxChars ? text : points.slice(0, maxChars).join("");
}

function stripCitationMarkers(text: string): string {
  return text.replace(CITATION_MARKER_PATTERN, "");
}

function isErrorMessage(message: MessageRecord): boolean {
  return message.metadata.isError === true;
}

/** Order two messages by `(createdAt, id)` — the thread's stable total order. */
function compareMessages(a: MessageRecord, b: MessageRecord): number {
  const at = Date.parse(a.createdAt);
  const bt = Date.parse(b.createdAt);
  if (at !== bt) return at - bt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether `message` sorts strictly after the cursor position. */
function isAfterCursor(
  message: MessageRecord,
  cursor: ExtractionCursor | null,
): boolean {
  if (!cursor) return true;
  const mt = Date.parse(message.createdAt);
  const ct = cursor.createdAt.getTime();
  if (mt !== ct) return mt > ct;
  return message.id > cursor.messageId;
}

/**
 * The pure core of batch building: given a thread's messages and the three
 * boundaries (how far memory extraction may look back, how far it has already
 * read, and which reply is still being written), produce the batch or `null`
 * when nothing new lies after the cursor.
 */
export function selectExtractionBatch(input: {
  messages: MessageRecord[];
  memoryExtractAfter: Date | null;
  cursor: ExtractionCursor | null;
  activeAssistantMessageId: string | null;
}): ExtractionBatch | null {
  const ordered = collapseSupersededMessages(input.messages)
    .slice()
    .sort(compareMessages);

  // Cut off the reply that is still being written and everything after it, so
  // the cursor never passes a half-written turn. The triggering user message
  // sits before it and is kept.
  let bounded = ordered;
  if (input.activeAssistantMessageId) {
    const cut = ordered.findIndex(
      (message) =>
        message.role === "assistant" &&
        message.id === input.activeAssistantMessageId,
    );
    if (cut !== -1) bounded = ordered.slice(0, cut);
  }

  const extractAfter = input.memoryExtractAfter?.getTime() ?? null;
  const window = bounded
    .filter(
      (message) =>
        isAfterCursor(message, input.cursor) &&
        (extractAfter === null || Date.parse(message.createdAt) > extractAfter),
    )
    .slice(0, MAX_BATCH_MESSAGES);

  if (window.length === 0) return null;

  const lastMessage = window[window.length - 1]!;

  // BYOK is judged over every user turn in the window, dropped or not: one
  // turn on a member's own provider taints the whole batch.
  const byok = window.some(
    (message) =>
      message.role === "user" &&
      readLlmExecutionMode(message.metadata) === "BYOK",
  );

  const userMessages: ExtractionUserMessage[] = [];
  const assistantExcerpts: ExtractionAssistantExcerpt[] = [];
  for (const message of window) {
    if (isErrorMessage(message)) continue;
    if (message.role === "user") {
      const text = message.content.trim();
      if (text.length === 0) continue;
      userMessages.push({
        id: message.id,
        createdAt: message.createdAt,
        text: truncate(message.content, USER_MESSAGE_MAX_CHARS),
      });
    } else if (message.role === "assistant") {
      const stripped = stripCitationMarkers(message.content).trim();
      if (stripped.length === 0) continue;
      assistantExcerpts.push({
        id: message.id,
        text: truncate(stripped, ASSISTANT_EXCERPT_MAX_CHARS),
      });
    }
  }

  return {
    userMessages,
    assistantExcerpts,
    last: { id: lastMessage.id, createdAt: new Date(lastMessage.createdAt) },
    byok,
    cursorBefore: input.cursor,
  };
}

export type BuildExtractionBatchDeps = {
  loadMessages: (threadId: string) => Promise<MessageRecord[]>;
  loadMemoryExtractAfter: (threadId: string) => Promise<Date | null>;
  loadCursor: (threadId: string) => Promise<ExtractionCursor | null>;
  loadActiveAssistantMessageId: (threadId: string) => Promise<string | null>;
};

export { type LlmExecutionMode };

/**
 * Load a thread's messages, boundaries and active reply, then build the batch.
 * The database access is injectable so the selection can be unit-tested with
 * fabricated messages.
 */
export async function buildExtractionBatch(
  threadId: string,
  deps: BuildExtractionBatchDeps = defaultBuildBatchDeps,
): Promise<ExtractionBatch | null> {
  const [messageRecords, memoryExtractAfter, cursor, activeAssistantMessageId] =
    await Promise.all([
      deps.loadMessages(threadId),
      deps.loadMemoryExtractAfter(threadId),
      deps.loadCursor(threadId),
      deps.loadActiveAssistantMessageId(threadId),
    ]);
  return selectExtractionBatch({
    messages: messageRecords,
    memoryExtractAfter,
    cursor,
    activeAssistantMessageId,
  });
}

async function loadMessagesFromDb(threadId: string): Promise<MessageRecord[]> {
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(asc(messages.createdAt));
  return rows.map((row) => ({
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
    contentJson: row.contentJson,
    metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
  }));
}

async function loadMemoryExtractAfterFromDb(
  threadId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ memoryExtractAfter: threads.memoryExtractAfter })
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  return row?.memoryExtractAfter ?? null;
}

async function loadCursorFromDb(
  threadId: string,
): Promise<ExtractionCursor | null> {
  const [row] = await db
    .select({
      messageId: memoryExtractionCursors.processedMessageId,
      createdAt: memoryExtractionCursors.processedMessageCreatedAt,
    })
    .from(memoryExtractionCursors)
    .where(eq(memoryExtractionCursors.threadId, threadId))
    .limit(1);
  return row ? { messageId: row.messageId, createdAt: row.createdAt } : null;
}

async function loadActiveAssistantMessageIdFromDb(
  threadId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ assistantMessageId: chatThreadRuns.assistantMessageId })
    .from(chatThreadRuns)
    .where(
      and(
        eq(chatThreadRuns.threadId, threadId),
        inArray(chatThreadRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .limit(1);
  return row?.assistantMessageId ?? null;
}

const defaultBuildBatchDeps: BuildExtractionBatchDeps = {
  loadMessages: loadMessagesFromDb,
  loadMemoryExtractAfter: loadMemoryExtractAfterFromDb,
  loadCursor: loadCursorFromDb,
  loadActiveAssistantMessageId: loadActiveAssistantMessageIdFromDb,
};
