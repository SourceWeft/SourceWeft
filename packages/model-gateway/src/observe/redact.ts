/**
 * The system prompt's `<user_memory>` block holds one person's private
 * long-term memories, while observation records are readable by organization
 * and workspace admins. Everything that records or exports prompt text runs it
 * through this first, before any preview, truncation or hash is taken.
 *
 * The opening tag counts only when a line break or the end of a cut-off string
 * follows, so prose that merely names the tag is left alone. Both tags may
 * arrive inside JSON text (`\n`, unicode-escaped angle brackets, `<\/`).
 * Content inside the block is escaped, so the first closing tag is the block's
 * own; without one the text was cut off, and everything after the opening tag
 * goes.
 *
 * This runs over whole, untrusted payloads, so every backslash quantifier is
 * bounded (an unbounded one backtracks quadratically over a long run). Eight
 * covers JSON nested four deep.
 */
const LT = String.raw`(?:<|\\{1,8}u003[cC])`;
const GT = String.raw`(?:>|\\{1,8}u003[eE])`;
const PRIVATE_BLOCK = new RegExp(
  String.raw`${LT}user_memory${GT}(?=\r|\n|\\{1,8}[rn]|$)[\s\S]*?(?:(${LT}\\{0,8}/user_memory${GT})|$)`,
  "g",
);

export function redactPrivatePromptBlocks(text: string): string {
  if (!text.includes("user_memory")) return text;
  return text.replace(
    PRIVATE_BLOCK,
    (_block, closingTag: string | undefined) =>
      `<user_memory>[REDACTED]${closingTag ? "</user_memory>" : ""}`,
  );
}

/**
 * A private chat tool echoes private text in its result so the owner's chat card
 * can show it, and that result is replayed to the model as a tool message on the
 * next turn: `memory_save` / `memory_forget` echo the saved memory, and
 * `chat_search` / `chat_read` return text from the owner's other private chats.
 * Observation records are admin-readable, so a tool result marked as private is
 * replaced whole before any preview is taken, keeping its own type marker. The
 * marker literals mirror `MEMORY_TOOL_RESULT_TYPE` in
 * `packages/contracts/src/memory.ts` and `CHAT_HISTORY_TOOL_RESULT_TYPE` in
 * `packages/contracts/src/chat-history.ts`; this package cannot import contracts.
 *
 * Only a string that actually *is* a private tool result is replaced: it must
 * parse as a JSON object whose top-level `type` is one of the markers. A message
 * that merely mentions a marker is left alone. Redaction runs on the whole value
 * before any preview or hash is taken, so the string here is the complete
 * result, never a truncated prefix.
 *
 * A memory result is small, but a `chat_read` result can run to ~12k chars (its
 * 12,000-char page content cap plus a bounded title, header and JSON overhead),
 * so the pre-parse cap sits well above that worst case — a real result is never
 * missed — while still bounding the cost of an unrelated payload that merely
 * contains a marker substring. The cheap marker check runs first, so the common
 * large payload returns at once; `JSON.parse` is linear, so this stays cheap
 * with no backtracking.
 */
const PRIVATE_TOOL_RESULT_MARKERS = [
  "memory_tool_result",
  "chat_history_result",
] as const;
const PRIVATE_TOOL_RESULT_MAX_CHARS = 32_768;

function privateToolResultReplacement(marker: string): string {
  return `{"type":"${marker}","redacted":true}`;
}

export function redactPrivateToolResult(text: string): string {
  if (text.length > PRIVATE_TOOL_RESULT_MAX_CHARS) return text;
  if (!PRIVATE_TOOL_RESULT_MARKERS.some((marker) => text.includes(marker))) {
    return text;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return text;
  }
  const type = (parsed as { type?: unknown }).type;
  return typeof type === "string" &&
    (PRIVATE_TOOL_RESULT_MARKERS as readonly string[]).includes(type)
    ? privateToolResultReplacement(type)
    : text;
}
