import {
  CHAT_READ_TOOL_NAME,
  CHAT_SEARCH_TOOL_NAME,
  MEMORY_FORGET_TOOL_NAME,
  MEMORY_SAVE_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import { CHAT_HISTORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/chat-history";
import { MEMORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/memory";
import { toObjectRecord } from "../../shared/records";

/**
 * Some chat tools carry, in both their arguments and their results, text that
 * belongs to one person alone and that no other member may read once a thread
 * is shared:
 *
 * - `memory_save` / `memory_forget` echo the person's long-term memory (the
 *   content they saved, its id and scope);
 * - `chat_search` / `chat_read` return text from the person's OTHER private
 *   chats (titles, snippets, whole messages).
 *
 * The owner sees it in their own transcript, but a thread can later be made
 * visible to the workspace, and from that point every read path that can serve
 * another person must strip it: a non-creator sees at most that the tool ran.
 *
 * This is the one place that knows what to strip and which neutral marker each
 * tool's result wears; callers decide *whether* to strip (the viewer is not the
 * thread's creator) and apply it at their own choke point (the stored-message
 * projection, the run event replay). Each tool keeps its own result type in the
 * neutral marker so the right card still renders.
 */

/** Private tool name → the neutral result type its card recognizes. */
const PRIVATE_TOOL_RESULT_TYPE: ReadonlyMap<string, string> = new Map([
  [MEMORY_SAVE_TOOL_NAME, MEMORY_TOOL_RESULT_TYPE],
  [MEMORY_FORGET_TOOL_NAME, MEMORY_TOOL_RESULT_TYPE],
  [CHAT_SEARCH_TOOL_NAME, CHAT_HISTORY_TOOL_RESULT_TYPE],
  [CHAT_READ_TOOL_NAME, CHAT_HISTORY_TOOL_RESULT_TYPE],
]);

/** Every neutral result-type marker a private tool stamps on its result. */
export const PRIVATE_TOOL_RESULT_MARKERS: ReadonlySet<string> = new Set(
  PRIVATE_TOOL_RESULT_TYPE.values(),
);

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

/** Strip a tool-call entry's private payload, keeping its identity and status. */
function redactToolCallEntry(item: unknown): unknown {
  const call = toObjectRecord(item);
  if (!call || !isPrivateToolName(call.tool)) {
    return item;
  }
  const { input: _input, output: _output, error: _error, ...rest } = call;
  return { ...rest, input: {}, output: redactedOutputForTool(call.tool) };
}

/** Strip a trace part's private output (its input is already dropped upstream). */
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
    out.toolCalls = metadata.toolCalls.map(redactToolCallEntry);
  }
  if (Array.isArray(metadata.traceParts)) {
    out.traceParts = metadata.traceParts.map(redactTracePart);
  }
  return out;
}

/**
 * Redact a single run-stream SSE payload. Every tool event carries its `tool`
 * name and its arguments/result in `input`, `output`, `data`, `error` and a
 * nested `toolCall`; for a private tool all of those are dropped and the result
 * is replaced by the neutral marker. A non-tool-event, a heartbeat, or a
 * comment line is returned unchanged.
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
    ...(nested
      ? {
          toolCall: (() => {
            const {
              input: _ni,
              output: _no,
              error: _ne,
              ...nestedRest
            } = nested;
            return {
              ...nestedRest,
              output: redactedOutputForTool(record.tool),
            };
          })(),
        }
      : {}),
  };
  return `${prefix}${JSON.stringify(redacted)}${body.slice(body.length - trailing)}`;
}
