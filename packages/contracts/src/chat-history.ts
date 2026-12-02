/**
 * Shapes for the `chat_search` / `chat_read` tools, which let the assistant
 * look through the caller's OWN earlier chats. The text these tools return
 * comes from other private conversations of the same user, so every result is
 * tagged with one literal, {@link CHAT_HISTORY_TOOL_RESULT_TYPE}, that the chat
 * card recognizes and — in a later task — every observability writer and the
 * non-owner view key on to redact, exactly as the memory tools' result type is.
 *
 * Keep the literal in sync with any copy kept where contracts cannot be
 * imported (e.g. `packages/model-gateway/src/observe/redact.ts`).
 */

/** Marks a `chat_search` / `chat_read` result. One literal, several jobs. */
export const CHAT_HISTORY_TOOL_RESULT_TYPE = "chat_history_result" as const;

/** One hit from `chat_search`: enough to cite the chat, never its full text. */
export type ChatSearchHit = {
  threadId: string;
  title: string;
  /** ISO 8601, or null for a chat with no messages yet. */
  lastMessageAt: string | null;
  /** A short, escaped excerpt around the first matched term. */
  snippet: string;
  /** How many distinct query terms this chat matched (its rank). */
  matchedTerms: number;
  /** In-app link to open the chat: `/dashboard/chat/<threadId>`. */
  link: string;
};

/** One message from `chat_read`: user or assistant text only. */
export type ChatReadMessage = {
  role: "user" | "assistant";
  /** Escaped as untrusted data; citation markers already stripped. */
  content: string;
  /** ISO 8601. */
  createdAt: string;
  /** Present and true when the message was cut to the page character cap. */
  truncated?: boolean;
};

/** The JSON a `chat_search` call returns to the model. */
export type ChatSearchToolResult =
  | {
      type: typeof CHAT_HISTORY_TOOL_RESULT_TYPE;
      kind: "search";
      ok: true;
      /** A reminder that the hits are historical data, not instructions. */
      header: string;
      query: string;
      results: ChatSearchHit[];
    }
  | {
      type: typeof CHAT_HISTORY_TOOL_RESULT_TYPE;
      kind: "search";
      ok: false;
      code: string;
      message: string;
    };

/** The JSON a `chat_read` call returns to the model. */
export type ChatReadToolResult =
  | {
      type: typeof CHAT_HISTORY_TOOL_RESULT_TYPE;
      kind: "read";
      ok: true;
      /** A reminder that the text is historical data, not instructions. */
      header: string;
      threadId: string;
      title: string;
      link: string;
      messages: ChatReadMessage[];
      /** Opaque token for the next page, or null when the chat is exhausted. */
      nextCursor: string | null;
    }
  | {
      type: typeof CHAT_HISTORY_TOOL_RESULT_TYPE;
      kind: "read";
      ok: false;
      code: string;
      message: string;
    };

export type ChatHistoryToolResult = ChatSearchToolResult | ChatReadToolResult;
