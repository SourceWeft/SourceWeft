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
 * A chat memory tool (`memory_save` / `memory_forget`) echoes the saved memory
 * in its result so the owner's chat card can show it, and that result is
 * replayed to the model as a tool message on the next turn. Observation records
 * are admin-readable, so a tool result marked as private memory is replaced
 * whole before any preview is taken. The marker literal mirrors
 * `MEMORY_TOOL_RESULT_TYPE` in `packages/contracts/src/memory.ts`; this package
 * cannot import contracts.
 *
 * Only a string that actually *is* a memory tool result is replaced: it must
 * parse as a JSON object whose top-level `type` is the marker. A message that
 * merely mentions the marker is left alone. Redaction runs on the whole value
 * before any preview or hash is taken, so the string here is the complete
 * result, never a truncated prefix; a result is small (content is capped at 500
 * chars), so a string far larger than one cannot be one and is skipped without
 * parsing. `JSON.parse` is linear, so this stays cheap with no backtracking.
 */
const MEMORY_TOOL_RESULT_MARKER = "memory_tool_result";
const MEMORY_TOOL_RESULT_REDACTED = `{"type":"${MEMORY_TOOL_RESULT_MARKER}","redacted":true}`;
const MEMORY_TOOL_RESULT_MAX_CHARS = 4096;

export function redactMemoryToolResult(text: string): string {
  if (
    text.length > MEMORY_TOOL_RESULT_MAX_CHARS ||
    !text.includes(MEMORY_TOOL_RESULT_MARKER)
  ) {
    return text;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  return parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as { type?: unknown }).type === MEMORY_TOOL_RESULT_MARKER
    ? MEMORY_TOOL_RESULT_REDACTED
    : text;
}
