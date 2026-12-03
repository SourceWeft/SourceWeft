import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  RemoveMessage,
  ToolMessage,
  type MessageContent,
} from "@langchain/core/messages";
import { REMOVE_ALL_MESSAGES } from "@langchain/langgraph";
import { createMiddleware } from "langchain";
import {
  isPrivateToolName,
  privateResultTypeFromText,
  privateToolResultType,
  PRIVATE_TOOL_RESULT_MARKERS,
} from "../../private-tool-redaction";

function imageBlockToHistoryText(
  block: Record<string, unknown>,
  index: number,
) {
  const url =
    typeof block.url === "string"
      ? block.url
      : typeof block.image_url === "string"
        ? block.image_url
        : typeof (block.image_url as { url?: unknown } | undefined)?.url ===
            "string"
          ? (block.image_url as { url: string }).url
          : "";
  const mimeType =
    typeof block.mimeType === "string"
      ? block.mimeType
      : typeof block.mime_type === "string"
        ? block.mime_type
        : "image";
  const isDataUrl = url.startsWith("data:");
  return `[attached image ${index + 1}: ${mimeType}${isDataUrl ? ", omitted from conversation history" : ""}]`;
}

function sanitizeMessageContentForHistory(content: unknown) {
  if (!Array.isArray(content)) {
    return { content, changed: false };
  }

  let imageIndex = 0;
  let changed = false;
  const next = content.map((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      return part;
    }
    const record = part as Record<string, unknown>;
    if (record.type !== "image" && record.type !== "image_url") {
      return part;
    }
    changed = true;
    const text = imageBlockToHistoryText(record, imageIndex);
    imageIndex += 1;
    return { type: "text", text };
  });

  return { content: next, changed };
}

export function sanitizeMessagesForHistory(messages: unknown) {
  if (!Array.isArray(messages)) {
    return { messages: [], changed: false };
  }

  let changed = false;
  const sanitized = messages.map((message) => {
    if (!HumanMessage.isInstance(message)) {
      return message;
    }
    const nextContent = sanitizeMessageContentForHistory(message.content);
    if (!nextContent.changed) {
      return message;
    }
    changed = true;
    return new HumanMessage({
      content: nextContent.content as MessageContent,
      id: message.id,
      name: message.name,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  });

  return { messages: sanitized, changed };
}

// ---------------------------------------------------------------------------
// Private-tool history scrubbing
//
// Two chat tool families carry text that belongs to the creator alone: the
// memory tools (`memory_save` / `memory_forget`) echo the creator's long-term
// memory, and the chat-history tools (`chat_search` / `chat_read`) return text
// from the creator's OTHER private chats. Both apply only to the creator's own
// private, attended, top-level chat. When a turn is not memory-eligible — a
// shared or workspace thread, another member, memory switched off, an
// unattended run, a sub-agent — the model must not read that text from history
// written while the thread was private. Before the messages reach the model
// (and before the summarizer reads them, so a new summary cannot copy the text
// into a shared thread), each private tool call's arguments and its result
// message are replaced by a neutral placeholder that keeps the tool's own
// result type. The tool-call identity and pairing are kept so the provider
// still sees a valid call/result pair.
//
// This happens only in the model request; the checkpoint is never rewritten, so
// a later eligible turn by the creator still has the real text.
// ---------------------------------------------------------------------------

/**
 * Which private tools a scrub covers. The default (undefined) scrubs every
 * private tool. The summarizer scrub narrows it to the chat-history tools, so
 * that on an eligible turn the summary cannot bake other-chat text into the
 * checkpoint while the main model's own input keeps it.
 */
export type PrivateToolScrubScope = {
  toolNames?: ReadonlySet<string>;
  resultMarkers?: ReadonlySet<string>;
};

type ResolvedScope = {
  matchesName: (name: unknown) => boolean;
  typeForName: (name: unknown) => string | undefined;
  markers: ReadonlySet<string>;
};

function resolveScope(scope?: PrivateToolScrubScope): ResolvedScope {
  const names = scope?.toolNames;
  const matchesName = (name: unknown) =>
    names
      ? typeof name === "string" && names.has(name)
      : isPrivateToolName(name);
  return {
    matchesName,
    typeForName: (name) =>
      matchesName(name) ? privateToolResultType(name) : undefined,
    markers: scope?.resultMarkers ?? PRIVATE_TOOL_RESULT_MARKERS,
  };
}

/** The neutral placeholder that keeps a private result's own card marker. */
function neutralResultFor(resultType: string): string {
  return JSON.stringify({ type: resultType, redacted: true });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Normalized LangChain `tool_calls`: blank a private call's args. */
function scrubNormalizedToolCalls(
  value: unknown,
  scope: ResolvedScope,
): {
  value: unknown;
  changed: boolean;
} {
  if (!Array.isArray(value)) return { value, changed: false };
  let changed = false;
  const next = value.map((call) => {
    const record = asRecord(call);
    if (!record || !scope.matchesName(record.name)) return call;
    changed = true;
    return { ...record, args: {} };
  });
  return { value: changed ? next : value, changed };
}

/** OpenAI-style `additional_kwargs.tool_calls`: blank the JSON arguments. */
function scrubRawToolCalls(
  value: unknown,
  scope: ResolvedScope,
): {
  value: unknown;
  changed: boolean;
} {
  if (!Array.isArray(value)) return { value, changed: false };
  let changed = false;
  const next = value.map((call) => {
    const record = asRecord(call);
    const fn = asRecord(record?.function);
    if (!record || !fn || !scope.matchesName(fn.name)) return call;
    changed = true;
    return { ...record, function: { ...fn, arguments: "{}" } };
  });
  return { value: changed ? next : value, changed };
}

/** Anthropic-style content `tool_use` blocks: blank the input. */
function scrubContentToolUse(
  content: unknown,
  scope: ResolvedScope,
): {
  content: unknown;
  changed: boolean;
} {
  if (!Array.isArray(content)) return { content, changed: false };
  let changed = false;
  const next = content.map((block) => {
    const record = asRecord(block);
    if (
      !record ||
      record.type !== "tool_use" ||
      !scope.matchesName(record.name)
    )
      return block;
    changed = true;
    return { ...record, input: {} };
  });
  return { content: changed ? next : content, changed };
}

/**
 * Replace the private text a scrub must remove with a neutral marker, in every
 * representation a provider might serialize: the normalized tool calls, the raw
 * OpenAI tool calls, the Anthropic content blocks, and the tool result message
 * (content and artifact). Messages are mapped one to one, so counts, order,
 * types and ids — and therefore pairing and the summarizer's index math — are
 * preserved. Each result keeps its own card marker. A `scope` narrows which
 * tools are scrubbed (default: every private tool).
 *
 * A tool result message is recognized by its `name`, by its paired tool-call id,
 * or — for a result message that carries neither — by an anchored, size-
 * independent prefix check on its content, so a ~12k `chat_read` page is never
 * missed regardless of length.
 */
export function scrubPrivateToolHistory(
  messages: unknown,
  scope?: PrivateToolScrubScope,
): {
  messages: BaseMessage[];
  changed: boolean;
} {
  if (!Array.isArray(messages)) return { messages: [], changed: false };

  const resolved = resolveScope(scope);

  // Tool-call ids that belong to a scoped private tool, mapped to the result
  // type to stamp, so a result message with no `name` of its own is still
  // recognized by its pairing id and redacted with the right card marker.
  const privateCallIdToType = new Map<string, string>();
  for (const message of messages) {
    if (!AIMessage.isInstance(message)) continue;
    for (const call of Array.isArray(message.tool_calls)
      ? message.tool_calls
      : []) {
      const type = resolved.typeForName(call.name);
      if (type && typeof call.id === "string") {
        privateCallIdToType.set(call.id, type);
      }
    }
  }

  let changed = false;
  const sanitized = messages.map((message) => {
    if (AIMessage.isInstance(message)) {
      const normalized = scrubNormalizedToolCalls(message.tool_calls, resolved);
      const kwargs = asRecord(message.additional_kwargs) ?? {};
      const raw = scrubRawToolCalls(kwargs.tool_calls, resolved);
      const content = scrubContentToolUse(message.content, resolved);
      if (!normalized.changed && !raw.changed && !content.changed) {
        return message;
      }
      changed = true;
      return new AIMessage({
        id: message.id,
        content: (content.changed
          ? content.content
          : message.content) as MessageContent,
        tool_calls: normalized.value as AIMessage["tool_calls"],
        invalid_tool_calls: message.invalid_tool_calls,
        additional_kwargs: (raw.changed
          ? { ...kwargs, tool_calls: raw.value }
          : message.additional_kwargs) as typeof message.additional_kwargs,
        response_metadata: message.response_metadata,
        usage_metadata: message.usage_metadata,
        name: message.name,
      });
    }

    if (ToolMessage.isInstance(message)) {
      const resultType =
        resolved.typeForName(message.name) ??
        (typeof message.tool_call_id === "string"
          ? privateCallIdToType.get(message.tool_call_id)
          : undefined) ??
        privateResultTypeFromText(message.content, resolved.markers);
      if (!resultType) return message;
      changed = true;
      return new ToolMessage({
        id: message.id,
        content: neutralResultFor(resultType),
        tool_call_id: message.tool_call_id,
        name: message.name,
        additional_kwargs: message.additional_kwargs,
        response_metadata: message.response_metadata,
        status: message.status,
      });
    }

    return message;
  });

  return { messages: sanitized as BaseMessage[], changed };
}

/**
 * The model-request choke point for private-tool privacy. On a non-eligible
 * turn it scrubs the history before the model — and the summarizer, which reads
 * the same `request.messages` — sees it. On an eligible turn it does nothing. It
 * never writes the checkpoint, so a later eligible turn still has the real text.
 */
export function createSourceWeftPrivateToolHistoryScrubMiddleware(input: {
  memoryEligible: boolean;
}) {
  return createMiddleware({
    name: "SourceWeftPrivateToolHistoryScrub",
    wrapModelCall: async (request, handler) => {
      if (input.memoryEligible) return handler(request);
      const scrubbed = scrubPrivateToolHistory(request.messages);
      return scrubbed.changed
        ? handler({ ...request, messages: scrubbed.messages })
        : handler(request);
    },
  });
}

export function createSourceWeftImageHistorySanitizerMiddleware() {
  return createMiddleware({
    name: "SourceWeftImageHistorySanitizer",
    afterAgent: async (state) => {
      const result = sanitizeMessagesForHistory(state.messages);
      if (!result.changed) {
        return;
      }
      return {
        messages: [
          new RemoveMessage({ id: REMOVE_ALL_MESSAGES }),
          ...result.messages,
        ],
      };
    },
  });
}
