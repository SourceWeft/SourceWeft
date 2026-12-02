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
 * - BYOK is decided per TURN, not per window: a user turn on the member's own
 *   provider (or one with no marker) taints the batch, and so does any assistant
 *   reply whose governing user turn is BYOK — including when that user turn sits
 *   before the cursor, before `memory_extract_after`, or was itself dropped. The
 *   whole batch is then skipped (the safer reading: never send a single tainted
 *   line to the platform);
 * - user text is capped at 4000 characters and assistant excerpts at 500, with
 *   citation markers stripped.
 *
 * The selection is a pure function (`selectExtractionBatch`) so every rule is
 * unit-testable without a database.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  chatThreadRuns,
  db,
  memoryExtractionCursors,
  messages,
  threads,
} from "@sourceweft/db";
import {
  type LlmExecutionMode,
  readLlmExecutionMode,
} from "../execution-mode";

/** At most this many messages after the cursor feed one extraction call. */
export const MAX_BATCH_MESSAGES = 30;
/**
 * At most this many characters of conversation text per batch. The window stops
 * at this budget AND the cursor's `last` stops with it, so a long chat is split
 * across batches rather than quietly dropping messages the cursor has passed.
 */
export const MAX_BATCH_CONVERSATION_CHARS = 24000;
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

/**
 * The only message fields batch selection needs. Deliberately minimal: the DB
 * loader selects just these columns (never `content_json` or the full
 * `metadata` blob), and `metadata` here carries only the two flags that are
 * read — `isError` and `llmExecutionMode`.
 */
export type BatchMessage = {
  id: string;
  parentMessageId: string | null;
  role: string;
  content: string;
  createdAt: string;
  metadata: Record<string, unknown>;
};

export type ExtractionCursor = { messageId: string; createdAt: Date };

export type ExtractionUserMessage = {
  id: string;
  createdAt: string;
  text: string;
};

export type ExtractionAssistantExcerpt = {
  id: string;
  createdAt: string;
  text: string;
};

export type ExtractionBatch = {
  userMessages: ExtractionUserMessage[];
  assistantExcerpts: ExtractionAssistantExcerpt[];
  /** The last message the batch covers; the cursor advances to here. */
  last: { id: string; createdAt: Date };
  /**
   * True when the window holds a BYOK (or unmarked) user turn, or an assistant
   * reply governed by one. Such a batch is never sent to the platform model;
   * the run skips it and advances the cursor.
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

function isErrorMessage(message: BatchMessage): boolean {
  return message.metadata.isError === true;
}

/** How many characters a message contributes to the model prompt (0 when dropped). */
function modelTextLength(message: BatchMessage): number {
  if (isErrorMessage(message)) return 0;
  if (message.role === "user") {
    const trimmed = message.content.trim();
    if (trimmed.length === 0) return 0;
    return [...truncate(message.content, USER_MESSAGE_MAX_CHARS)].length;
  }
  if (message.role === "assistant") {
    const stripped = stripCitationMarkers(message.content).trim();
    if (stripped.length === 0) return 0;
    return [...truncate(stripped, ASSISTANT_EXCERPT_MAX_CHARS)].length;
  }
  return 0;
}

/**
 * Keep the newest version of every message: a message named as another's
 * `parentMessageId` has been superseded. Generic so it runs over the minimal
 * batch shape without loading the full message record.
 */
function collapseSuperseded<
  T extends { id: string; parentMessageId: string | null },
>(items: T[]): T[] {
  const superseded = new Set(
    items
      .map((item) => item.parentMessageId)
      .filter((value): value is string => typeof value === "string" && value.length > 0),
  );
  return items.filter((item) => !superseded.has(item.id));
}

/** Order two messages by `(createdAt, id)` — the thread's stable total order. */
function compareMessages(a: BatchMessage, b: BatchMessage): number {
  const at = Date.parse(a.createdAt);
  const bt = Date.parse(b.createdAt);
  if (at !== bt) return at - bt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether `message` sorts strictly after the cursor position. */
function isAfterCursor(
  message: BatchMessage,
  cursor: ExtractionCursor | null,
): boolean {
  if (!cursor) return true;
  const mt = Date.parse(message.createdAt);
  const ct = cursor.createdAt.getTime();
  if (mt !== ct) return mt > ct;
  return message.id > cursor.messageId;
}

/**
 * For each assistant message, whether its governing user turn (the nearest
 * preceding user message in the FULL ordered list) is BYOK, unmarked, or
 * absent. Built over every message, including those before the cursor, before
 * `memory_extract_after`, or dropped as errors — a BYOK user turn taints its
 * reply no matter where it sits.
 */
function assistantsGovernedByByok(ordered: BatchMessage[]): Set<string> {
  const governed = new Set<string>();
  let lastUserMode: LlmExecutionMode | null = null;
  for (const message of ordered) {
    if (message.role === "user") {
      lastUserMode = readLlmExecutionMode(message.metadata);
    } else if (message.role === "assistant") {
      if (lastUserMode === null || lastUserMode === "BYOK") {
        governed.add(message.id);
      }
    }
  }
  return governed;
}

/**
 * The pure core of batch building: given a thread's messages and the three
 * boundaries (how far memory extraction may look back, how far it has already
 * read, and which reply is still being written), produce the batch or `null`
 * when nothing new lies after the cursor.
 */
export function selectExtractionBatch(input: {
  messages: BatchMessage[];
  memoryExtractAfter: Date | null;
  cursor: ExtractionCursor | null;
  activeAssistantMessageId: string | null;
}): ExtractionBatch | null {
  const ordered = collapseSuperseded(input.messages).slice().sort(compareMessages);
  const byokGovernedAssistants = assistantsGovernedByByok(ordered);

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
  const candidates = bounded.filter(
    (message) =>
      isAfterCursor(message, input.cursor) &&
      (extractAfter === null || Date.parse(message.createdAt) > extractAfter),
  );

  // Bound the window by both message count and total prompt characters. `last`
  // is the final included message, so the cursor advances only over what was
  // sent and the next batch resumes from the first message the budget excluded.
  const window: BatchMessage[] = [];
  let usedChars = 0;
  for (const message of candidates) {
    if (window.length >= MAX_BATCH_MESSAGES) break;
    const contribution = modelTextLength(message);
    if (
      window.length > 0 &&
      usedChars + contribution > MAX_BATCH_CONVERSATION_CHARS
    ) {
      break;
    }
    window.push(message);
    usedChars += contribution;
  }

  if (window.length === 0) return null;

  const lastMessage = window[window.length - 1]!;

  // BYOK taints the batch per turn: a BYOK (or unmarked) user turn in the
  // window, or an assistant reply whose governing user turn is BYOK — so a
  // BYOK-regenerated reply cannot slip in behind a GLOBAL user message.
  const byok = window.some(
    (message) =>
      (message.role === "user" &&
        readLlmExecutionMode(message.metadata) === "BYOK") ||
      (message.role === "assistant" && byokGovernedAssistants.has(message.id)),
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
        createdAt: message.createdAt,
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
  loadMessages: (threadId: string) => Promise<BatchMessage[]>;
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

async function loadMessagesFromDb(threadId: string): Promise<BatchMessage[]> {
  // Only the columns batch selection reads: never `content_json`, and only the
  // two metadata flags rather than the whole blob.
  const rows = await db
    .select({
      id: messages.id,
      parentMessageId: messages.parentMessageId,
      role: messages.role,
      content: messages.content,
      createdAt: messages.createdAt,
      isError: sql<boolean>`(${messages.metadata} ->> 'isError') = 'true'`,
      executionMode: sql<
        string | null
      >`${messages.metadata} ->> 'llmExecutionMode'`,
    })
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(asc(messages.createdAt));
  return rows.map((row) => ({
    id: row.id,
    parentMessageId: row.parentMessageId,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    metadata: {
      ...(row.isError ? { isError: true } : {}),
      ...(row.executionMode ? { llmExecutionMode: row.executionMode } : {}),
    },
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
