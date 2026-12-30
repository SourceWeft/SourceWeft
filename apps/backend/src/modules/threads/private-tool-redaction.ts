import {
  CHAT_READ_TOOL_NAME,
  CHAT_SEARCH_TOOL_NAME,
  MEMORY_FORGET_TOOL_NAME,
  MEMORY_SAVE_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import {
  BROWSER_TOOL_NAMES as BROWSER_TOOL_NAME_LIST,
  BROWSER_TOOL_RESULT_TYPE,
} from "@sourceweft/contracts/browser";
import { CHAT_HISTORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/chat-history";
import { MEMORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/memory";
import {
  CURRENT_PAGE_RESULT_TYPE,
  READ_CURRENT_PAGE_TOOL_NAME,
} from "@sourceweft/contracts/on-screen";
import { toObjectRecord } from "../../shared/records";

/**
 * Some chat tools carry, in both their arguments and their results, text that
 * belongs to one person alone and that no other member may read once a thread
 * is shared:
 *
 * - `memory_save` / `memory_forget` echo the person's long-term memory (the
 *   content they saved, its id and scope);
 * - `chat_search` / `chat_read` return text from the person's OTHER private
 *   chats (titles, snippets, whole messages);
 * - the `browser_*` tools return text and screenshots from pages opened in the
 *   person's own browser (the page body, its URL and title) — content that is
 *   theirs alone, the same way (Issue #810);
 * - `read_current_page` returns the page beside the extension's side panel
 *   (its text, title and URL, or a screenshot) — the same kind of content,
 *   read from the same browser (Issue #793).
 *
 * The owner sees it in their own transcript, but a thread can later be made
 * visible to the workspace, and from that point every read path that can serve
 * another person must strip it: a non-creator sees at most that the tool ran.
 *
 * This is the one place that knows what to strip and which neutral marker each
 * tool's result wears; callers decide *whether* to strip (the viewer is not the
 * thread's creator) and apply it at their own choke point (the stored-message
 * projection, the run event replay). Each tool keeps its own result type in the
 * neutral marker so the right card still renders. Redaction fails closed: a
 * private tool's entry is replaced by a minimal {id, tool, status} shell plus
 * the neutral marker, so no unknown field can carry private text through.
 */

/** The memory tool names, whose results echo the person's long-term memory. */
export const MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set([
  MEMORY_SAVE_TOOL_NAME,
  MEMORY_FORGET_TOOL_NAME,
]);

/** The chat-history tool names, whose results carry other private chats' text. */
export const CHAT_HISTORY_TOOL_NAMES: ReadonlySet<string> = new Set([
  CHAT_SEARCH_TOOL_NAME,
  CHAT_READ_TOOL_NAME,
]);

/** The browser tool names, whose results carry page text from the person's own browser. */
export const BROWSER_TOOL_NAMES: ReadonlySet<string> = new Set(
  BROWSER_TOOL_NAME_LIST,
);

/** The tool that reads the page beside the side panel (Issue #793). */
export const CURRENT_PAGE_TOOL_NAMES: ReadonlySet<string> = new Set([
  READ_CURRENT_PAGE_TOOL_NAME,
]);

/** Private tool name → the neutral result type its card recognizes. */
const PRIVATE_TOOL_RESULT_TYPE: ReadonlyMap<string, string> = new Map([
  [MEMORY_SAVE_TOOL_NAME, MEMORY_TOOL_RESULT_TYPE],
  [MEMORY_FORGET_TOOL_NAME, MEMORY_TOOL_RESULT_TYPE],
  [CHAT_SEARCH_TOOL_NAME, CHAT_HISTORY_TOOL_RESULT_TYPE],
  [CHAT_READ_TOOL_NAME, CHAT_HISTORY_TOOL_RESULT_TYPE],
  ...BROWSER_TOOL_NAME_LIST.map(
    (name) => [name, BROWSER_TOOL_RESULT_TYPE] as const,
  ),
  [READ_CURRENT_PAGE_TOOL_NAME, CURRENT_PAGE_RESULT_TYPE],
]);

/** Every neutral result-type marker a private tool stamps on its result. */
export const PRIVATE_TOOL_RESULT_MARKERS: ReadonlySet<string> = new Set(
  PRIVATE_TOOL_RESULT_TYPE.values(),
);

/** The result marker the memory tools stamp on their results. */
export const MEMORY_RESULT_MARKER = MEMORY_TOOL_RESULT_TYPE;

/** The result marker the chat-history tools stamp on their results. */
export const CHAT_HISTORY_RESULT_MARKER = CHAT_HISTORY_TOOL_RESULT_TYPE;

/** The result marker the browser tools stamp on their results. */
export const BROWSER_RESULT_MARKER = BROWSER_TOOL_RESULT_TYPE;

/** The result marker `read_current_page` stamps on its result. */
export const CURRENT_PAGE_RESULT_MARKER = CURRENT_PAGE_RESULT_TYPE;

export function isPrivateToolName(tool: unknown): boolean {
  return typeof tool === "string" && PRIVATE_TOOL_RESULT_TYPE.has(tool);
}

/** The neutral result type a private tool's redacted output must wear, if any. */
export function privateToolResultType(tool: unknown): string | undefined {
  return typeof tool === "string"
    ? PRIVATE_TOOL_RESULT_TYPE.get(tool)
    : undefined;
}

/**
 * Beyond this length the anchored prefix is the only check: a real result is
 * never missed (the prefix is size-independent), and an arbitrarily large
 * unrelated payload is never parsed. Our results are far smaller, so a
 * non-canonical copy worth re-parsing always fits.
 */
const PRIVATE_RESULT_PARSE_MAX_CHARS = 65_536;

/**
 * The marker a serialized string IS a private tool result for. First an anchored,
 * SIZE-INDEPENDENT prefix check — `{"type":"<marker>"` with a bounded run of
 * leading whitespace — which is exactly what our tools' `JSON.stringify`
 * produces, so a real result (even a ~12k `chat_read` page) is recognized without
 * parsing. Behind it, for a string up to a safe bound, a structural fallback
 * parses the object so a non-canonical serialization is still caught: pretty-
 * printed output, `"type": ` with a space, `type` not the first key, or more than
 * eight leading whitespace characters. A string that merely mentions a marker
 * somewhere inside is left alone. No regex. A caller may narrow `markers` to one
 * family (e.g. chat-history only).
 */
export function privateResultTypeFromText(
  text: unknown,
  markers: ReadonlySet<string> = PRIVATE_TOOL_RESULT_MARKERS,
): string | undefined {
  if (typeof text !== "string") return undefined;
  let start = 0;
  // Skip a bounded run of leading whitespace (our results have none, but a
  // re-serialized copy might); never scan an unbounded whitespace prefix.
  while (start < text.length && start < 8 && /\s/.test(text[start]!)) {
    start += 1;
  }
  for (const marker of markers) {
    if (text.startsWith(`{"type":"${marker}"`, start)) {
      return marker;
    }
  }
  // Structural fallback (bounded): only when a marker actually appears, so an
  // unrelated payload is never parsed.
  if (text.length > PRIVATE_RESULT_PARSE_MAX_CHARS) return undefined;
  let mayMatch = false;
  for (const marker of markers) {
    if (text.includes(marker)) {
      mayMatch = true;
      break;
    }
  }
  if (!mayMatch) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const type = (parsed as { type?: unknown }).type;
  return typeof type === "string" && markers.has(type) ? type : undefined;
}

/**
 * What a non-creator sees in place of a private tool's result: the chat card
 * still shows that the tool ran, but with no content, id, scope, action, hits
 * or undo. The neutral marker keeps the tool's own result type so the card can
 * tell a memory result from a chat-history result.
 */
function redactedOutputForTool(tool: unknown): {
  type: string;
  redacted: true;
} {
  return {
    type: privateToolResultType(tool) ?? MEMORY_TOOL_RESULT_TYPE,
    redacted: true,
  };
}

/**
 * Fail-closed redaction of one tool-call array entry (the shape shared by stored
 * message `toolCalls`, the trace output's `toolCalls`, and an SSE event's nested
 * `toolCall`). For a private tool the entry is rebuilt from a minimal whitelist —
 * `id`, `tool`, `status`, the neutral marker output, and the two numeric fields a
 * follower's live view needs (`sequence` for trace-event ids and ordering,
 * `latencyMs`) — so arguments, errors, display data and any unknown field are
 * dropped, not merely blanked. `sequence` and `latencyMs` are kept only when they
 * are numbers, so no text can smuggle through them. A non-private entry is
 * returned unchanged.
 */
export function redactPrivateToolCallEntry(item: unknown): unknown {
  const call = toObjectRecord(item);
  if (!call || !isPrivateToolName(call.tool)) {
    return item;
  }
  const redacted: Record<string, unknown> = {
    tool: call.tool,
    output: redactedOutputForTool(call.tool),
  };
  if (typeof call.id === "string") redacted.id = call.id;
  if (call.status !== undefined) redacted.status = call.status;
  if (typeof call.sequence === "number") redacted.sequence = call.sequence;
  if (typeof call.latencyMs === "number") redacted.latencyMs = call.latencyMs;
  return redacted;
}

/**
 * Strip a trace part's private payload. A trace part's structural fields (kind,
 * order, toolCallId, id) carry no private text and are kept so the client can
 * still render the timeline; only the input and output are removed.
 */
function redactTracePart(item: unknown): unknown {
  const part = toObjectRecord(item);
  if (!part || part.kind !== "tool" || !isPrivateToolName(part.tool)) {
    return item;
  }
  const { input: _input, output: _output, error: _error, ...rest } = part;
  return { ...rest, output: redactedOutputForTool(part.tool) };
}

/**
 * Remove the private text a non-creator must not read from one assistant
 * message's client metadata: the private tool calls' arguments and results, and
 * the same in the trace parts. Everything else is untouched.
 */
export function redactPrivateToolsFromAssistantMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...metadata };
  if (Array.isArray(metadata.toolCalls)) {
    out.toolCalls = metadata.toolCalls.map(redactPrivateToolCallEntry);
  }
  if (Array.isArray(metadata.traceParts)) {
    out.traceParts = metadata.traceParts.map(redactTracePart);
  }
  return out;
}

/**
 * Redact every private tool-call entry from a tool-call array written to an
 * admin-readable trace (the end-trace output). Each entry is rebuilt from the
 * fail-closed whitelist, so no argument or result text reaches the trace.
 */
export function redactPrivateToolsFromToolCallArray(value: unknown): unknown {
  return Array.isArray(value) ? value.map(redactPrivateToolCallEntry) : value;
}

/**
 * Redact a single run-stream SSE payload. Every tool event carries its `tool`
 * name and its arguments/result in `input`, `args`, `output`, `data`, `error`
 * and a nested `toolCall`; for a private tool all of those are dropped and the
 * result is replaced by the neutral marker, the nested `toolCall` being rebuilt
 * fail-closed. A non-tool-event, a heartbeat, or a comment line is returned
 * unchanged.
 */
export function redactPrivateToolsFromSsePayload(payload: string): string {
  const prefix = "data: ";
  if (!payload.startsWith(prefix)) {
    return payload;
  }
  const body = payload.slice(prefix.length);
  const trailing = body.length - body.trimEnd().length;
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return payload;
  }
  const record = toObjectRecord(event);
  if (!record || !isPrivateToolName(record.tool)) {
    return payload;
  }
  const {
    input: _input,
    args: _args,
    output: _output,
    data: _data,
    error: _error,
    toolCall,
    ...rest
  } = record;
  const nested = toObjectRecord(toolCall);
  const redacted = {
    ...rest,
    output: redactedOutputForTool(record.tool),
    ...(nested ? { toolCall: redactPrivateToolCallEntry(nested) } : {}),
  };
  return `${prefix}${JSON.stringify(redacted)}${body.slice(body.length - trailing)}`;
}
