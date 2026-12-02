import {
  MEMORY_FORGET_TOOL_NAME,
  MEMORY_SAVE_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import { MEMORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/memory";
import { toObjectRecord } from "../../shared/records";

/**
 * A long-term memory is private to the person whose memory it is. A chat memory
 * tool (`memory_save` / `memory_forget`) carries that person's memory text — the
 * content they said, the memory id and its scope — in both its arguments and its
 * result. The owner sees it in their own transcript, but a thread can later be
 * made visible to the workspace, and from that point every read path that can
 * serve another person must strip it: a non-creator sees at most that a memory
 * tool ran.
 *
 * This is the one place that knows what to strip; callers decide *whether* to
 * strip (the viewer is not the thread's creator) and apply it at their own
 * choke point (the stored-message projection, the run event replay).
 */

const MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set([
  MEMORY_SAVE_TOOL_NAME,
  MEMORY_FORGET_TOOL_NAME,
]);

export function isMemoryToolName(tool: unknown): boolean {
  return typeof tool === "string" && MEMORY_TOOL_NAMES.has(tool);
}

/**
 * What a non-creator sees in place of the result: the chat card still shows that
 * a memory tool ran, but with no content, id, scope, action or undo.
 */
const REDACTED_MEMORY_OUTPUT = {
  type: MEMORY_TOOL_RESULT_TYPE,
  redacted: true,
} as const;

/**
 * Strip ONE tool-call entry's memory payload, keeping its identity and status.
 * A memory tool's `input` (the arguments, which carry the memory text), `output`
 * (the result) and `error` are dropped; the result is replaced by the neutral
 * marker. An entry for any other tool is returned unchanged. Used both for the
 * stored-message projection a non-creator reads and for the admin-readable
 * thread trace output, which also serializes the arguments.
 */
export function redactMemoryToolCallEntry(item: unknown): unknown {
  const call = toObjectRecord(item);
  if (!call || !isMemoryToolName(call.tool)) {
    return item;
  }
  const { input: _input, output: _output, error: _error, ...rest } = call;
  return { ...rest, input: {}, output: { ...REDACTED_MEMORY_OUTPUT } };
}

/** Strip a trace part's memory output (its input is already dropped upstream). */
function redactTracePart(item: unknown): unknown {
  const part = toObjectRecord(item);
  if (!part || part.kind !== "tool" || !isMemoryToolName(part.tool)) {
    return item;
  }
  const { input: _input, output: _output, error: _error, ...rest } = part;
  return { ...rest, output: { ...REDACTED_MEMORY_OUTPUT } };
}

/**
 * Remove the memory text a non-creator must not read from one assistant
 * message's client metadata: the memory tool calls' arguments and results, and
 * the same in the trace parts. Everything else is untouched.
 */
export function redactMemoryFromAssistantMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...metadata };
  if (Array.isArray(metadata.toolCalls)) {
    out.toolCalls = metadata.toolCalls.map(redactMemoryToolCallEntry);
  }
  if (Array.isArray(metadata.traceParts)) {
    out.traceParts = metadata.traceParts.map(redactTracePart);
  }
  return out;
}

/**
 * Redact a single run-stream SSE payload. Every tool event carries its `tool`
 * name and its arguments/result in `input`, `output`, `data`, `error` and a
 * nested `toolCall`; for a memory tool all of those are dropped and the result
 * is replaced by the neutral marker. A non-tool-event, a heartbeat, or a
 * comment line is returned unchanged.
 */
export function redactMemoryFromSsePayload(payload: string): string {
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
  if (!record || !isMemoryToolName(record.tool)) {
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
    output: { ...REDACTED_MEMORY_OUTPUT },
    ...(nested
      ? {
          toolCall: (() => {
            const {
              input: _ni,
              output: _no,
              error: _ne,
              ...nestedRest
            } = nested;
            return { ...nestedRest, output: { ...REDACTED_MEMORY_OUTPUT } };
          })(),
        }
      : {}),
  };
  return `${prefix}${JSON.stringify(redacted)}${body.slice(body.length - trailing)}`;
}
