/**
 * Two system-prompt blocks hold one person's private text, while observation
 * records are readable by organization and workspace admins:
 * - `<user_memory>` holds their long-term memories;
 * - `<side_panel_page>` holds the title of the web page beside the browser
 *   extension's side panel (Issue #793, design 5.8: logs never record it).
 * Everything that records or exports prompt text runs it through this first,
 * before any preview, truncation or hash is taken, so the redaction holds by
 * rule wherever the block lands, however short the prompt before it.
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
const PRIVATE_PROMPT_BLOCK_TAGS = ["user_memory", "side_panel_page"] as const;
const LT = String.raw`(?:<|\\{1,8}u003[cC])`;
const GT = String.raw`(?:>|\\{1,8}u003[eE])`;
const TAG = `(${PRIVATE_PROMPT_BLOCK_TAGS.join("|")})`;
const PRIVATE_BLOCK = new RegExp(
  String.raw`${LT}${TAG}${GT}(?=\r|\n|\\{1,8}[rn]|$)[\s\S]*?(?:(${LT}\\{0,8}/\1${GT})|$)`,
  "g",
);

export function redactPrivatePromptBlocks(text: string): string {
  if (!PRIVATE_PROMPT_BLOCK_TAGS.some((tag) => text.includes(tag))) {
    return text;
  }
  return text.replace(
    PRIVATE_BLOCK,
    (_block, tag: string, closingTag: string | undefined) =>
      `<${tag}>[REDACTED]${closingTag ? `</${tag}>` : ""}`,
  );
}

/**
 * A private chat tool echoes private text in its result so the owner's chat card
 * can show it, and that result is replayed to the model as a tool message on the
 * next turn: `memory_save` / `memory_forget` echo the saved memory,
 * `chat_search` / `chat_read` return text from the owner's other private chats,
 * and the `browser_*` tools return page text, URL and title from pages opened in
 * the owner's own browser (Issue #810), as does `read_current_page` for the
 * page beside the side panel (Issue #793). Observation records are admin-readable,
 * so a tool result marked as private is replaced whole before any preview is
 * taken, keeping its own type marker. The marker literals mirror
 * `MEMORY_TOOL_RESULT_TYPE` in `packages/contracts/src/memory.ts`,
 * `CHAT_HISTORY_TOOL_RESULT_TYPE` in `packages/contracts/src/chat-history.ts`,
 * `BROWSER_TOOL_RESULT_TYPE` in `packages/contracts/src/browser.ts` and
 * `CURRENT_PAGE_RESULT_TYPE` in `packages/contracts/src/on-screen.ts`; this
 * package cannot import contracts.
 *
 * Detection first uses an anchored, SIZE-INDEPENDENT prefix check: our tools
 * always serialize a result with `JSON.stringify`, whose output begins exactly
 * `{"type":"<marker>"` (a bounded run of leading whitespace is tolerated for a
 * re-serialized copy). This recognizes a real result — even a ~12k `chat_read`
 * page whose content is all control characters, which no fixed pre-parse cap
 * could safely bound — without parsing. Behind it, for a string up to a safe
 * bound, a structural fallback parses the object so a non-canonical
 * serialization is still caught (pretty-printed output, `"type": ` with a space,
 * `type` not the first key, or more than eight leading whitespace characters). A
 * string that merely mentions a marker somewhere inside is left alone. No
 * backtracking regex.
 */
const PRIVATE_TOOL_RESULT_MARKERS = [
  "memory_tool_result",
  "chat_history_result",
  "browser_tool_result",
  "current_page_result",
] as const;
// Beyond this length the anchored prefix is the only check; our results are far
// smaller, so a non-canonical copy worth re-parsing always fits.
const PRIVATE_TOOL_RESULT_PARSE_MAX_CHARS = 65_536;

function privateToolResultReplacement(marker: string): string {
  return `{"type":"${marker}","redacted":true}`;
}

export function redactPrivateToolResult(text: string): string {
  let start = 0;
  while (start < text.length && start < 8 && /\s/.test(text[start]!)) {
    start += 1;
  }
  for (const marker of PRIVATE_TOOL_RESULT_MARKERS) {
    if (text.startsWith(`{"type":"${marker}"`, start)) {
      return privateToolResultReplacement(marker);
    }
  }
  // Structural fallback (bounded): only when a marker actually appears, so an
  // unrelated payload is never parsed.
  if (
    text.length > PRIVATE_TOOL_RESULT_PARSE_MAX_CHARS ||
    !PRIVATE_TOOL_RESULT_MARKERS.some((marker) => text.includes(marker))
  ) {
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
