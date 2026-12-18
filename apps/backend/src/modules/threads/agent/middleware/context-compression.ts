import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import {
  AIMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { LangChainModelExecutionConfig } from "@sourceweft/model-gateway";
import { isUserRequestMessage } from "./pinned-skill-message";
import {
  ClearToolUsesEdit,
  contextEditingMiddleware,
  countTokensApproximately,
  createMiddleware,
  type AgentMiddleware,
  type ContextEdit,
  type TokenCounter,
} from "langchain";
import {
  createSummarizationMiddleware,
  type AnyBackendProtocol,
} from "deepagents";
import {
  endSpan,
  startSpan,
  type TraceContext,
} from "../../../llm-observability";
import { ContentError } from "../../../content/errors";
import { config } from "../../../../shared/config";
import {
  agentToolNamesByCapability,
  hasAgentToolCapability,
} from "@sourceweft/agent-tool-registry";
import { toObjectRecord } from "../../../../shared/records";
import { readBooleanEnv } from "../../../../shared/env";
import {
  BROWSER_RESULT_MARKER,
  BROWSER_TOOL_NAMES,
  CHAT_HISTORY_RESULT_MARKER,
  CHAT_HISTORY_TOOL_NAMES,
  CURRENT_PAGE_RESULT_MARKER,
  CURRENT_PAGE_TOOL_NAMES,
} from "../../private-tool-redaction";
import { scrubPrivateToolHistory } from "./history-sanitizer";
import {
  isAgentStepFinalizing,
  getAgentStepReplayMessage,
} from "./step-budget";

/**
 * The summarizer only ever sees the chat-history tools (`chat_search` /
 * `chat_read`), the browser tools (`browser_*`) and `read_current_page`
 * scrubbed, so neither other private chats' text nor page text from the
 * person's own browser or the page beside the side panel can be baked into a
 * checkpoint summary — not even on an eligible turn, where the main model
 * legitimately keeps that text in its own input. Memory is deliberately left
 * untouched here: its own eligibility gate governs whether it reaches the
 * summarizer.
 */
const SUMMARY_PRIVATE_SCRUB_SCOPE = {
  toolNames: new Set([
    ...CHAT_HISTORY_TOOL_NAMES,
    ...BROWSER_TOOL_NAMES,
    ...CURRENT_PAGE_TOOL_NAMES,
  ]),
  resultMarkers: new Set([
    CHAT_HISTORY_RESULT_MARKER,
    BROWSER_RESULT_MARKER,
    CURRENT_PAGE_RESULT_MARKER,
  ]),
} as const;

const DEFAULT_CONTEXT_LENGTH = config.chat.agent.defaultContextLength;
export const SOURCEWEFT_TOOL_OUTPUT_PLACEHOLDER =
  "[cleared - older tool output trimmed for context]";
const RECENT_TOOL_RESULTS_TO_KEEP = 5;
const RECENT_MESSAGES_TO_KEEP = 20;
const SUMMARY_MESSAGE_TRIGGER = 40;
const MAX_RESERVED_OUTPUT_TOKENS = config.chat.agent.maxReservedOutputTokens;
const OVERSIZED_CURRENT_TURN_TOOL_NAMES = new Set(
  agentToolNamesByCapability("oversized_current_turn").filter((name) =>
    hasAgentToolCapability(name, "oversized_current_turn"),
  ),
);

export const SOURCEWEFT_HISTORY_PATH_PREFIX = "/conversation_history";

export const SOURCEWEFT_PROTECTED_SYSTEM_BLOCKS = [
  "<system_instruction>",
  "<evidence_workflow>",
  "<citation_instructions>",
  "<output_rules>",
  "<runtime_context>",
  "<source_scope>",
  "<selected_skills>",
  "<user_memory>",
  "<team_memory>",
];

export const SOURCEWEFT_SUMMARY_SECTIONS = [
  "## Goal",
  "## Constraints",
  "## Progress",
  "## Key Decisions",
  "## Next Steps",
  "## Critical Context",
  "## Relevant Sources",
  "## Non-Evidence Reminder",
];

export const SOURCEWEFT_STRUCTURED_SUMMARY_PROMPT = `You are SourceWeft's conversation memory compressor.

Create a concise structured summary of the older conversation history. This summary is conversation memory only. It is not source evidence and cannot support source-grounded factual claims.

Rules:
- Preserve the user's goal, constraints, preferences, completed progress, key decisions, and next steps.
- Preserve source locator hints only, such as source titles, source ids, paths, query keywords, or tool names that may help future retrieval.
- Do not preserve long source excerpts, full tool outputs, chain-of-thought, private reasoning, or secret-like values.
- Do not summarize or rewrite protected system/policy/runtime blocks: ${SOURCEWEFT_PROTECTED_SYSTEM_BLOCKS.join(", ")}.
- Remove reusable citation markers. Rewrite markers such as [citation:c12] as plain text like "old citation marker c12 removed".
- Never imply that this summary can be used as evidence. Future source-grounded claims must retrieve current-turn evidence with citations again.

Return exactly these Markdown headings, in this order, with concise bullets where useful:
${SOURCEWEFT_SUMMARY_SECTIONS.join("\n")}

<messages>
{conversation}
</messages>`;

export const SOURCEWEFT_SUMMARY_PREFIX =
  "SourceWeft compressed conversation memory. This is not source evidence and cannot support source-grounded factual claims:";

export type SourceWeftContextCompressionBudget = {
  contextLength: number;
  reservedOutputTokens: number;
  usableInputTokens: number;
  contextEditingTriggerTokens: number;
  contextEditingClearAtLeastTokens: number;
  summarizationTriggerTokens: number;
  recentToolResultsToKeep: number;
  recentMessagesToKeep: number;
  summaryMessageTrigger: number;
  historyPathPrefix: string;
};

export type SourceWeftContextCompressionReport = {
  enabled: boolean;
  contextEditingEnabled: boolean;
  toolPruned: boolean;
  summarized: boolean;
  summaryModelAlias: string | null;
  estimatedInputTokensBefore: number | null;
  estimatedInputTokensAfter: number | null;
  retainedMessageCount: number | null;
  triggerReason: string | null;
  prunedToolCount: number;
  contextLength: number;
  usableInputTokens: number;
  error?: string | null;
};

export type SourceWeftContextCompressionMiddlewareInput = {
  modelAlias: string;
  gatewayConfigId?: string | null;
  execution?: LangChainModelExecutionConfig;
  chatProfileConfig?: unknown;
  reportKey?: string;
  traceContext?: TraceContext;
};

type CompressionSettings = {
  enabled: boolean;
  contextEditingEnabled: boolean;
  traceEnabled: boolean;
  budget: SourceWeftContextCompressionBudget;
};

const compressionReports = new Map<
  string,
  SourceWeftContextCompressionReport
>();

function finitePositiveInteger(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.floor(value);
}

function readContextLength(configJson: unknown) {
  const record = toObjectRecord(configJson);
  if (!record) {
    return DEFAULT_CONTEXT_LENGTH;
  }

  for (const key of [
    "contextLength",
    "context_length",
    "contextWindow",
    "context_window",
    "maxContextTokens",
  ]) {
    const value = finitePositiveInteger(record[key]);
    if (value) {
      return value;
    }
  }

  const nestedConfig = toObjectRecord(record.config);
  const nestedModel = toObjectRecord(record.model);
  return (
    finitePositiveInteger(nestedConfig?.contextLength) ??
    finitePositiveInteger(nestedModel?.contextLength) ??
    DEFAULT_CONTEXT_LENGTH
  );
}

export function resolveSourceWeftContextCompressionBudget(
  chatProfileConfig?: unknown,
): SourceWeftContextCompressionBudget {
  const contextLength = readContextLength(chatProfileConfig);
  const reservedOutputTokens = Math.min(
    MAX_RESERVED_OUTPUT_TOKENS,
    Math.floor(contextLength * 0.25),
  );
  const usableInputTokens = Math.max(1, contextLength - reservedOutputTokens);

  return {
    contextLength,
    reservedOutputTokens,
    usableInputTokens,
    contextEditingTriggerTokens: Math.max(
      1,
      Math.floor(usableInputTokens * 0.55),
    ),
    contextEditingClearAtLeastTokens: Math.max(
      1,
      Math.floor(usableInputTokens * 0.15),
    ),
    summarizationTriggerTokens: Math.max(
      1,
      Math.floor(usableInputTokens * 0.8),
    ),
    recentToolResultsToKeep: RECENT_TOOL_RESULTS_TO_KEEP,
    recentMessagesToKeep: RECENT_MESSAGES_TO_KEEP,
    summaryMessageTrigger: SUMMARY_MESSAGE_TRIGGER,
    historyPathPrefix: SOURCEWEFT_HISTORY_PATH_PREFIX,
  };
}

function resolveSettings(
  input: SourceWeftContextCompressionMiddlewareInput,
): CompressionSettings {
  return {
    enabled: readBooleanEnv("SOURCEWEFT_AGENT_COMPACTION_ENABLED", true),
    contextEditingEnabled: readBooleanEnv(
      "SOURCEWEFT_CONTEXT_EDITING_ENABLED",
      true,
    ),
    traceEnabled: readBooleanEnv("SOURCEWEFT_CONTEXT_COMPRESSION_TRACE", true),
    budget: resolveSourceWeftContextCompressionBudget(input.chatProfileConfig),
  };
}

function uniqueReasons(...values: Array<string | null | undefined>) {
  const reasons = new Set<string>();
  for (const value of values) {
    if (!value) {
      continue;
    }
    for (const reason of value.split(",")) {
      const trimmed = reason.trim();
      if (trimmed) {
        reasons.add(trimmed);
      }
    }
  }
  return reasons.size > 0 ? Array.from(reasons).join(",") : null;
}

function mergeReport(
  previous: SourceWeftContextCompressionReport | undefined,
  next: Partial<SourceWeftContextCompressionReport>,
): SourceWeftContextCompressionReport {
  return {
    enabled: next.enabled ?? previous?.enabled ?? true,
    contextEditingEnabled:
      next.contextEditingEnabled ?? previous?.contextEditingEnabled ?? true,
    toolPruned: previous?.toolPruned === true || next.toolPruned === true,
    summarized: previous?.summarized === true || next.summarized === true,
    summaryModelAlias:
      next.summaryModelAlias ?? previous?.summaryModelAlias ?? null,
    estimatedInputTokensBefore:
      Math.max(
        previous?.estimatedInputTokensBefore ?? 0,
        next.estimatedInputTokensBefore ?? 0,
      ) || null,
    estimatedInputTokensAfter:
      next.estimatedInputTokensAfter ??
      previous?.estimatedInputTokensAfter ??
      null,
    retainedMessageCount:
      next.retainedMessageCount ?? previous?.retainedMessageCount ?? null,
    triggerReason: uniqueReasons(previous?.triggerReason, next.triggerReason),
    prunedToolCount: Math.max(
      previous?.prunedToolCount ?? 0,
      next.prunedToolCount ?? 0,
    ),
    contextLength:
      next.contextLength ?? previous?.contextLength ?? DEFAULT_CONTEXT_LENGTH,
    usableInputTokens:
      next.usableInputTokens ??
      previous?.usableInputTokens ??
      DEFAULT_CONTEXT_LENGTH,
    error: next.error ?? previous?.error ?? null,
  };
}

function recordCompressionReport(
  reportKey: string | undefined,
  report: Partial<SourceWeftContextCompressionReport>,
) {
  if (!reportKey) {
    return;
  }
  compressionReports.set(
    reportKey,
    mergeReport(compressionReports.get(reportKey), report),
  );
}

export function consumeSourceWeftContextCompressionReport(
  reportKey: string | undefined,
) {
  if (!reportKey) {
    return null;
  }
  const report = compressionReports.get(reportKey) ?? null;
  compressionReports.delete(reportKey);
  return report;
}

export function sanitizeSourceWeftSummaryText(text: string) {
  return text
    .replace(/\[citation:([^\]\s]+)\]/gi, "old citation marker $1 removed")
    .replace(/\bcitation:([a-z0-9_-]+)\b/gi, "old citation marker $1")
    .replace(/<citation\b[^>]*>.*?<\/citation>/gis, "old citation removed");
}

function sanitizeSourceWeftSummaryContent(content: unknown): unknown {
  if (typeof content === "string") {
    return sanitizeSourceWeftSummaryText(content);
  }
  if (!Array.isArray(content)) {
    return content;
  }
  return content.map((block) => {
    if (
      !block ||
      typeof block !== "object" ||
      typeof (block as { text?: unknown }).text !== "string"
    ) {
      return block;
    }
    return {
      ...block,
      text: sanitizeSourceWeftSummaryText((block as { text: string }).text),
    };
  });
}

function sanitizeSourceWeftSummaryMessage<T extends BaseMessage>(
  message: T,
): T {
  const sanitizedContent = sanitizeSourceWeftSummaryContent(message.content);
  if (sanitizedContent === message.content) {
    return message;
  }
  return Object.assign(Object.create(Object.getPrototypeOf(message)), message, {
    content: sanitizedContent,
  }) as T;
}

export function sanitizeSourceWeftSummaryResponse<T>(response: T): T {
  if (!response || typeof response !== "object") {
    return response;
  }
  const content = (response as { content?: unknown }).content;
  const sanitizedContent = sanitizeSourceWeftSummaryContent(content);
  if (sanitizedContent === content) {
    return response;
  }
  return Object.assign(
    Object.create(Object.getPrototypeOf(response)),
    response,
    { content: sanitizedContent },
  ) as T;
}

/**
 * Preserve the billed model's complete runtime identity while sanitizing only
 * the summary response that Deep Agents will persist in checkpoint state.
 */
export function createSourceWeftSummaryModel(
  model: BaseLanguageModel,
  beforeSummary?: () => void,
) {
  return new Proxy(model, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "invoke" && typeof value === "function") {
        return async (...args: unknown[]) => {
          const messages = args[0];
          const firstContent = Array.isArray(messages)
            ? (messages[0] as { content?: unknown } | undefined)?.content
            : null;
          // Deep Agents receives this wrapper as request.model so its internal
          // summary call cannot bypass sanitation. The middleware adapter
          // restores the original runtime model before normal generation.
          // Only the dedicated summary invocation may rewrite citations.
          const isSummary =
            typeof firstContent === "string" &&
            firstContent.startsWith(
              "You are SourceWeft's conversation memory compressor.",
            );
          if (isSummary) {
            beforeSummary?.();
            const invocation = toObjectRecord(args[1]) ?? {};
            args[1] = {
              ...invocation,
              tags: [
                ...(Array.isArray(invocation.tags) ? invocation.tags : []),
                "langsmith:nostream",
                "sourceweft:internal-model",
              ],
              metadata: {
                ...toObjectRecord(invocation.metadata),
                sourceweftInternalModel: true,
              },
            };
          }
          const response = await Promise.resolve(value.apply(target, args));
          return isSummary
            ? sanitizeSourceWeftSummaryResponse(response)
            : response;
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createSourceWeftSummarizationMiddleware(input: {
  userMessageId?: string | null;
  backend: AnyBackendProtocol;
  chatProfileConfig?: unknown;
  model: BaseLanguageModel;
}) {
  const budget = resolveSourceWeftContextCompressionBudget(
    input.chatProfileConfig,
  );
  const nativeMiddleware = (
    model: BaseLanguageModel,
    keep: number,
    triggerTokens: number = budget.summarizationTriggerTokens,
  ) =>
    createSummarizationMiddleware({
      backend: input.backend,
      model,
      trigger: [
        { type: "tokens", value: triggerTokens },
        { type: "messages", value: budget.summaryMessageTrigger },
      ],
      keep: { type: "messages", value: keep },
      summaryPrompt: SOURCEWEFT_STRUCTURED_SUMMARY_PROMPT,
      historyPathPrefix: budget.historyPathPrefix,
    });
  const middleware = nativeMiddleware(input.model, budget.recentMessagesToKeep);
  const wrapModelCall = middleware.wrapModelCall;
  if (typeof wrapModelCall !== "function") {
    throw new Error(
      "Deep Agents SummarizationMiddleware is missing wrapModelCall.",
    );
  }

  return {
    ...middleware,
    wrapModelCall: (
      request: Parameters<typeof wrapModelCall>[0],
      handler: Parameters<typeof wrapModelCall>[1],
    ) => {
      if (isAgentStepFinalizing(request.state)) return handler(request);
      // This authoritative response already exists in the checkpoint. Its tool
      // results are legitimately pending approval, so there is no model input
      // to validate/compress yet. Replay still traverses native afterModel/HITL.
      const replay = getAgentStepReplayMessage(
        request.state,
        input.userMessageId,
      );
      if (replay) return replay;
      const currentTurnStart = latestHumanMessageIndex(request.messages);
      if (currentTurnStart >= 0) {
        groupCompleteToolExchanges(
          request.messages.slice(currentTurnStart),
          true,
        );
      }
      // The normal agent request carries policy separately in systemMessage.
      // If a caller embeds system messages in history, leave that protected
      // suffix intact as well; native cutoff indexes still refer to original state.
      const firstSystem = request.messages.findIndex(
        (message) => message._getType() === "system",
      );
      const protectedStarts = [currentTurnStart, firstSystem].filter(
        (index) => index >= 0,
      );
      const protectedStart =
        protectedStarts.length > 0
          ? Math.min(...protectedStarts)
          : request.messages.length;
      const previousSummary = toObjectRecord(request.state._summarizationEvent);
      const keep = Math.max(
        budget.recentMessagesToKeep,
        request.messages.length -
          protectedStart +
          // If only a previous summary precedes the protected turn, there is
          // no new old history to compress. Keep that summary as well.
          (previousSummary?.cutoffIndex === protectedStart ? 1 : 0),
      );
      let summaryInvoked = false;
      let failedGeneration: { error: unknown } | undefined;
      const summaryModel = createSourceWeftSummaryModel(input.model, () => {
        // Deep Agents retries a failed post-summary generation by summarizing
        // the entire conversation. That would discard the protected current
        // turn. Preserve its original error instead of another model call.
        if (failedGeneration) {
          throw failedGeneration.error;
        }
        summaryInvoked = true;
      });
      const originalMessages = new WeakMap<object, BaseMessage>();
      // Build the summary from scrubbed copies so neither other chats' text nor
      // browser page text ever reaches the summarizer (and thus never the
      // checkpoint summary). The originals are restored for the real agent
      // generation below, so the main model keeps that text on an eligible turn.
      const chatScrubbed = scrubPrivateToolHistory(
        request.messages,
        SUMMARY_PRIVATE_SCRUB_SCOPE,
      );
      const forSummary = chatScrubbed.changed
        ? chatScrubbed.messages
        : request.messages;
      const sanitizedMessages = forSummary.map((message, index) => {
        const original = request.messages[index] ?? message;
        const sanitized = sanitizeSourceWeftSummaryMessage(message);
        if (sanitized !== original) {
          originalMessages.set(sanitized, original);
        }
        return sanitized;
      });
      // The native middleware measures its token trigger on the scrubbed copies,
      // but the main model receives the originals. On a small-context model that
      // gap could let the real request overflow before summarization fires, so
      // the token trigger is lowered by the deficit the scrub removed.
      const triggerTokens = resolveSourceWeftSummaryTriggerTokens({
        baseTriggerTokens: budget.summarizationTriggerTokens,
        originals: request.messages,
        summarized: sanitizedMessages,
        changed: chatScrubbed.changed,
      });
      // keep is per invocation, so concurrent requests cannot shrink each
      // other's protected window. History/session state remains native.
      const scopedWrap = nativeMiddleware(
        summaryModel,
        keep,
        triggerTokens,
      ).wrapModelCall;
      if (typeof scopedWrap !== "function") {
        throw new Error(
          "Deep Agents SummarizationMiddleware is missing wrapModelCall.",
        );
      }

      return scopedWrap(
        {
          ...request,
          // Deep Agents writes the messages it summarizes to the backend
          // before generating the condensed summary. Give that internal flow
          // citation-safe copies so stale markers never enter checkpoint files.
          messages: sanitizedMessages,
          // Deep Agents prefers request.model over options.model. Supplying the
          // scoped wrapper here ensures summary sanitation is actually active.
          model: summaryModel,
        },
        async (forwardedRequest) => {
          // Preserve any runtime model binding/settings for the real agent
          // generation. Only Deep Agents' internal summary call uses the
          // scoped wrapper above.
          const restoredMessages = forwardedRequest.messages.map(
            (message) => originalMessages.get(message) ?? message,
          );
          const boundary = latestHumanMessageIndex(restoredMessages);
          const previousMessages = restoredMessages.slice(
            0,
            boundary >= 0 ? boundary : restoredMessages.length,
          );
          const currentMessages =
            boundary >= 0 ? restoredMessages.slice(boundary) : [];
          try {
            return await handler({
              ...forwardedRequest,
              // Messages retained for the actual agent call remain current-turn
              // evidence. Restore their original citation markers by identity;
              // generated summary messages have no mapping and stay sanitized.
              messages: [
                ...groupCompleteToolExchanges(previousMessages, false).flat(),
                ...groupCompleteToolExchanges(currentMessages, true).flat(),
              ],
              model: request.model,
            });
          } catch (error) {
            if (summaryInvoked) {
              failedGeneration = { error };
            }
            throw error;
          }
        },
      );
    },
  };
}

export function estimateSourceWeftMessageTokens(messages: BaseMessage[]) {
  return countTokensApproximately(messages);
}

/**
 * The summarizer measures its token trigger on the scrubbed copies it will
 * summarize, but the main model receives the originals. When the scrub removed
 * text (a large `chat_read` result), the scrubbed copies under-count, so on a
 * small-context model the real request could overflow before summarization
 * fires. Lower the token trigger by that deficit, floored at 1 (the native
 * middleware is rebuilt per invocation). With no scrub the trigger is unchanged.
 */
export function resolveSourceWeftSummaryTriggerTokens(input: {
  baseTriggerTokens: number;
  originals: BaseMessage[];
  summarized: BaseMessage[];
  changed: boolean;
}): number {
  if (!input.changed) return input.baseTriggerTokens;
  const deficit = Math.max(
    0,
    estimateSourceWeftMessageTokens(input.originals) -
      estimateSourceWeftMessageTokens(input.summarized),
  );
  return Math.max(1, input.baseTriggerTokens - deficit);
}

function estimateSingleMessageTokens(message: BaseMessage) {
  return estimateSourceWeftMessageTokens([message]);
}

// Pinned skill instructions are HumanMessages that follow the user's message;
// the turn starts at what the user wrote, so they stay inside the current turn.
function latestHumanMessage(messages: BaseMessage[]) {
  const index = latestHumanMessageIndex(messages);
  return index >= 0 ? (messages[index] ?? null) : null;
}

function latestHumanMessageIndex(messages: BaseMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isUserRequestMessage(messages[index])) {
      return index;
    }
  }
  return -1;
}

function latestHumanBoundary(messages: BaseMessage[]) {
  const index = latestHumanMessageIndex(messages);
  return index >= 0 ? index : messages.length;
}

function isToolResultFromTool(
  message: BaseMessage,
  toolNames: ReadonlySet<string>,
) {
  if (!ToolMessage.isInstance(message)) {
    return false;
  }
  return typeof message.name === "string" && toolNames.has(message.name);
}

function assertCurrentTurnToolResultsFit(
  messages: BaseMessage[],
  budget: SourceWeftContextCompressionBudget,
) {
  const currentTurnStart = latestHumanBoundary(messages);
  const currentTurnMessages = messages.slice(currentTurnStart + 1);
  for (const message of currentTurnMessages) {
    if (!isToolResultFromTool(message, OVERSIZED_CURRENT_TURN_TOOL_NAMES)) {
      continue;
    }
    const tokens = estimateSingleMessageTokens(message);
    if (tokens <= budget.usableInputTokens) {
      continue;
    }
    const toolName = ToolMessage.isInstance(message) ? message.name : null;
    if (toolName && hasAgentToolCapability(toolName, "read_tool_output")) {
      throw new ContentError(
        413,
        "SOURCE_CONTEXT_TOO_LARGE",
        "The current source read is larger than the available model input context. Narrow the source scope or use targeted search before retrying.",
      );
    }
    throw new ContentError(
      413,
      "TOOL_RESULT_TOO_LARGE",
      "The current tool result is larger than the available model input context. Narrow the request before retrying.",
    );
  }
}

export function assertSourceWeftCurrentUserMessageFits(
  messages: BaseMessage[],
  budget: SourceWeftContextCompressionBudget,
) {
  const message = latestHumanMessage(messages);
  if (!message) {
    return;
  }
  const tokens = estimateSingleMessageTokens(message);
  if (tokens <= budget.usableInputTokens) {
    return;
  }
  throw new ContentError(
    413,
    "MESSAGE_TOO_LARGE",
    "The current message is larger than the available model input context. Shorten the message or narrow the source range before retrying.",
  );
}

export function fallbackSourceWeftMessagesToRecentWindow(
  messages: BaseMessage[],
  budget: SourceWeftContextCompressionBudget,
) {
  const systemMessages: BaseMessage[] = [];
  const conversationMessages: BaseMessage[] = [];
  for (const message of messages) {
    if ((message as { _getType?: () => string })._getType?.() === "system") {
      systemMessages.push(message);
    } else {
      conversationMessages.push(message);
    }
  }

  const currentTurnStart = latestHumanMessageIndex(conversationMessages);
  const protectedSuffix =
    currentTurnStart >= 0 ? conversationMessages.slice(currentTurnStart) : [];
  const previousMessages =
    currentTurnStart >= 0
      ? conversationMessages.slice(0, currentTurnStart)
      : conversationMessages;
  // Never repair a current turn by discarding its evidence or inventing results.
  // Malformed older history can be removed, but an incomplete current exchange
  // must be resolved by its caller before sending it to a model.
  const protectedGroups = groupCompleteToolExchanges(protectedSuffix, true);
  const previousGroups = groupCompleteToolExchanges(previousMessages, false);
  const recentGroups: BaseMessage[][] = [];
  let kept = 0;
  for (let index = previousGroups.length - 1; index >= 0; index -= 1) {
    const group = previousGroups[index]!;
    if (kept + group.length > budget.recentMessagesToKeep) {
      break;
    }
    recentGroups.unshift(group);
    kept += group.length;
  }
  const recentPrefix = recentGroups.flat();
  const nextMessages = [
    ...systemMessages,
    ...recentPrefix,
    ...protectedGroups.flat(),
  ];
  messages.splice(0, messages.length, ...nextMessages);
}

/** A tool exchange is an assistant call plus all of its contiguous results. */
function groupCompleteToolExchanges(
  messages: BaseMessage[],
  protectCurrentTurn: boolean,
) {
  const groups: BaseMessage[][] = [];
  const invalidHistory = () => {
    if (protectCurrentTurn) {
      throw new ContentError(
        400,
        "INVALID_TOOL_HISTORY",
        "The current turn contains incomplete or unmatched tool messages.",
      );
    }
  };
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (ToolMessage.isInstance(message)) {
      invalidHistory();
      continue;
    }
    if (!AIMessage.isInstance(message) || !message.tool_calls?.length) {
      groups.push([message]);
      continue;
    }
    const callIds = new Set(message.tool_calls.map((call) => call.id));
    const resultIds = new Set<string>();
    const group: BaseMessage[] = [message];
    let valid =
      !callIds.has(undefined) &&
      !callIds.has("") &&
      callIds.size === message.tool_calls.length;
    while (ToolMessage.isInstance(messages[index + 1])) {
      const result = messages[++index] as ToolMessage;
      if (!callIds.has(result.tool_call_id)) {
        invalidHistory();
        continue;
      }
      if (resultIds.has(result.tool_call_id)) {
        valid = false;
      }
      resultIds.add(result.tool_call_id);
      group.push(result);
    }
    if (!valid || resultIds.size !== callIds.size) {
      invalidHistory();
      continue;
    }
    groups.push(group);
  }
  return groups;
}

function triggerReasons(input: {
  tokens: number;
  messages: number;
  budget: SourceWeftContextCompressionBudget;
}) {
  const reasons: string[] = [];
  if (input.tokens >= input.budget.contextEditingTriggerTokens) {
    reasons.push("context_edit_threshold");
  }
  if (input.tokens >= input.budget.summarizationTriggerTokens) {
    reasons.push("summarization_token_threshold");
  }
  if (input.messages >= input.budget.summaryMessageTrigger) {
    reasons.push("summarization_message_threshold");
  }
  return reasons.length > 0 ? reasons.join(",") : null;
}

function countClearedToolResults(messages: BaseMessage[]) {
  return messages.filter((message) => {
    if (!ToolMessage.isInstance(message)) {
      return false;
    }
    const metadata = toObjectRecord(message.response_metadata);
    const contextEditing = toObjectRecord(metadata?.context_editing);
    return contextEditing?.cleared === true;
  }).length;
}

class SourceWeftCurrentTurnAwareClearToolUsesEdit implements ContextEdit {
  private readonly edit: ClearToolUsesEdit;

  constructor(private readonly budget: SourceWeftContextCompressionBudget) {
    this.edit = new ClearToolUsesEdit({
      trigger: { tokens: 1 },
      keep: { messages: budget.recentToolResultsToKeep },
      clearToolInputs: false,
      placeholder: SOURCEWEFT_TOOL_OUTPUT_PLACEHOLDER,
    });
  }

  async apply(params: {
    messages: BaseMessage[];
    countTokens: TokenCounter;
    model?: BaseLanguageModel;
  }) {
    const tokens = await params.countTokens(params.messages);
    if (tokens < this.budget.contextEditingTriggerTokens) {
      return;
    }

    const currentTurnStart = latestHumanMessageIndex(params.messages);
    const editableEnd =
      currentTurnStart >= 0 ? currentTurnStart : params.messages.length;
    if (editableEnd <= 0) {
      return;
    }

    const editableMessages = params.messages.slice(0, editableEnd);
    await this.edit.apply({
      messages: editableMessages,
      countTokens: params.countTokens,
      model: params.model as BaseLanguageModel,
    });
    params.messages.splice(0, editableEnd, ...editableMessages);
  }
}

export function createSourceWeftToolOutputEdit(
  budget: SourceWeftContextCompressionBudget,
): ContextEdit {
  return new SourceWeftCurrentTurnAwareClearToolUsesEdit(budget);
}

function compressionScope(traceContext?: TraceContext) {
  return {
    teamId: traceContext?.teamId,
    workspaceId: traceContext?.workspaceId,
    threadId: traceContext?.threadId,
    userId: traceContext?.userId,
    messageId: traceContext?.messageId,
  };
}

async function recordCompressionSpan(input: {
  traceContext?: TraceContext;
  enabled: boolean;
  operation: "context.edit" | "context.summarize" | "context.overflow_retry";
  modelAlias: string | null;
  metadata: Record<string, unknown>;
  status?: "ok" | "error";
  error?: unknown;
}) {
  if (!input.enabled || !input.traceContext) {
    return;
  }

  const { traceContext } = input;
  const span = await startSpan({
    ...traceContext,
    name: input.operation,
    kind: "system",
    operation: input.operation,
    payloadMode: "metadata_only",
    metadata: {
      ...compressionScope(traceContext),
      modelAlias: input.modelAlias,
      ...input.metadata,
    },
  });

  await endSpan({
    traceId: traceContext.traceId,
    teamId: traceContext.teamId,
    workspaceId: traceContext.workspaceId,
    spanId: span.spanId,
    status: input.status ?? (input.error ? "error" : "ok"),
    payloadMode: "metadata_only",
    errorCode:
      input.error instanceof Error
        ? ((input.error as { code?: string }).code ?? input.error.name)
        : null,
    errorMessage: input.error instanceof Error ? input.error.message : null,
    metadata: input.metadata,
  });
}

function isContextOverflowError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }
  const errorRecord = error as Error & { code?: unknown; status?: unknown };
  const code = typeof errorRecord.code === "string" ? errorRecord.code : "";
  const status =
    typeof errorRecord.status === "number" ? String(errorRecord.status) : "";
  const text = `${error.name} ${code} ${status} ${error.message}`.toLowerCase();
  return (
    text.includes("context_length_exceeded") ||
    text.includes("context window") ||
    text.includes("maximum context") ||
    text.includes("prompt is too long") ||
    text.includes("input is too long") ||
    text.includes("too many tokens")
  );
}

function errorSummary(error: unknown) {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`.slice(0, 240);
  }
  return String(error).slice(0, 240);
}

function createSourceWeftCompressionTraceMiddleware(input: {
  settings: CompressionSettings;
  reportKey?: string;
  traceContext?: TraceContext;
  modelAlias: string;
  summaryModelAlias: string | null;
}) {
  let beforeModelTokens: number | null = null;
  let beforeModelMessageCount: number | null = null;
  let overflowRetried = false;

  return createMiddleware({
    name: "SourceWeftContextCompressionTrace",
    beforeModel: async (state) => {
      if (isAgentStepFinalizing(state)) return;
      const messages = Array.isArray(state.messages)
        ? (state.messages as BaseMessage[])
        : [];
      beforeModelTokens = estimateSourceWeftMessageTokens(messages);
      beforeModelMessageCount = messages.length;
      assertSourceWeftCurrentUserMessageFits(messages, input.settings.budget);
      assertCurrentTurnToolResultsFit(messages, input.settings.budget);

      recordCompressionReport(input.reportKey, {
        enabled: input.settings.enabled,
        contextEditingEnabled: input.settings.contextEditingEnabled,
        summaryModelAlias: input.summaryModelAlias,
        estimatedInputTokensBefore: beforeModelTokens,
        retainedMessageCount: messages.length,
        triggerReason: triggerReasons({
          tokens: beforeModelTokens,
          messages: messages.length,
          budget: input.settings.budget,
        }),
        contextLength: input.settings.budget.contextLength,
        usableInputTokens: input.settings.budget.usableInputTokens,
      });
    },
    wrapModelCall: async (request, handler) => {
      if (isAgentStepFinalizing(request.state)) return handler(request);
      const beforeCallTokens = estimateSourceWeftMessageTokens(
        request.messages,
      );
      const beforeCallClearedTools = countClearedToolResults(request.messages);
      const beforeCallMessageCount = request.messages.length;

      const finalizeReport = async (extraReason?: string) => {
        const afterTokens = estimateSourceWeftMessageTokens(request.messages);
        const afterClearedTools = countClearedToolResults(request.messages);
        const prunedToolCount = Math.max(
          0,
          afterClearedTools - beforeCallClearedTools,
        );
        const toolPruned =
          prunedToolCount > 0 || afterTokens < beforeCallTokens;
        const summarized =
          (beforeModelTokens ?? beforeCallTokens) > beforeCallTokens ||
          (beforeModelMessageCount ?? beforeCallMessageCount) >
            beforeCallMessageCount;
        const reason = uniqueReasons(
          triggerReasons({
            tokens: beforeModelTokens ?? beforeCallTokens,
            messages: beforeModelMessageCount ?? beforeCallMessageCount,
            budget: input.settings.budget,
          }),
          extraReason,
        );

        recordCompressionReport(input.reportKey, {
          enabled: input.settings.enabled,
          contextEditingEnabled: input.settings.contextEditingEnabled,
          toolPruned,
          summarized,
          summaryModelAlias: input.summaryModelAlias,
          estimatedInputTokensBefore: beforeModelTokens ?? beforeCallTokens,
          estimatedInputTokensAfter: afterTokens,
          retainedMessageCount: request.messages.length,
          triggerReason: reason,
          prunedToolCount,
          contextLength: input.settings.budget.contextLength,
          usableInputTokens: input.settings.budget.usableInputTokens,
        });

        if (
          beforeCallTokens >= input.settings.budget.contextEditingTriggerTokens
        ) {
          await recordCompressionSpan({
            traceContext: input.traceContext,
            enabled: input.settings.traceEnabled,
            operation: "context.edit",
            modelAlias: input.modelAlias,
            metadata: {
              triggerThreshold:
                input.settings.budget.contextEditingTriggerTokens,
              beforeTokenEstimate: beforeCallTokens,
              afterTokenEstimate: afterTokens,
              prunedToolCount,
              summaryGenerated: summarized,
              triggerReason: reason,
            },
          });
        }

        const summaryTriggered =
          (beforeModelTokens ?? beforeCallTokens) >=
            input.settings.budget.summarizationTriggerTokens ||
          (beforeModelMessageCount ?? beforeCallMessageCount) >=
            input.settings.budget.summaryMessageTrigger;
        if (summaryTriggered) {
          await recordCompressionSpan({
            traceContext: input.traceContext,
            enabled: input.settings.traceEnabled,
            operation: "context.summarize",
            modelAlias: input.summaryModelAlias,
            metadata: {
              triggerThreshold:
                input.settings.budget.summarizationTriggerTokens,
              messageTrigger: input.settings.budget.summaryMessageTrigger,
              beforeTokenEstimate: beforeModelTokens ?? beforeCallTokens,
              afterTokenEstimate: beforeCallTokens,
              prunedToolCount,
              summaryGenerated: summarized,
              triggerReason: reason,
              historyPathPrefix: input.settings.budget.historyPathPrefix,
            },
          });
        }
      };

      try {
        const response = await handler(request);
        await finalizeReport();
        return response;
      } catch (error) {
        if (!overflowRetried && isContextOverflowError(error)) {
          overflowRetried = true;
          fallbackSourceWeftMessagesToRecentWindow(
            request.messages,
            input.settings.budget,
          );
          recordCompressionReport(input.reportKey, {
            enabled: input.settings.enabled,
            contextEditingEnabled: input.settings.contextEditingEnabled,
            summaryModelAlias: input.summaryModelAlias,
            triggerReason: "context_overflow",
            error: errorSummary(error),
            contextLength: input.settings.budget.contextLength,
            usableInputTokens: input.settings.budget.usableInputTokens,
          });
          await recordCompressionSpan({
            traceContext: input.traceContext,
            enabled: input.settings.traceEnabled,
            operation: "context.overflow_retry",
            modelAlias: input.modelAlias,
            metadata: {
              beforeTokenEstimate: beforeCallTokens,
              afterTokenEstimate: estimateSourceWeftMessageTokens(
                request.messages,
              ),
              triggerReason: "context_overflow",
              retryAttempt: 1,
            },
          });

          try {
            const response = await handler(request);
            await finalizeReport("context_overflow_retry");
            return response;
          } catch (retryError) {
            recordCompressionReport(input.reportKey, {
              enabled: input.settings.enabled,
              contextEditingEnabled: input.settings.contextEditingEnabled,
              summaryModelAlias: input.summaryModelAlias,
              triggerReason: "context_overflow_retry_failed",
              error: errorSummary(retryError),
              contextLength: input.settings.budget.contextLength,
              usableInputTokens: input.settings.budget.usableInputTokens,
            });
            await recordCompressionSpan({
              traceContext: input.traceContext,
              enabled: input.settings.traceEnabled,
              operation: "context.overflow_retry",
              modelAlias: input.modelAlias,
              status: "error",
              error: retryError,
              metadata: {
                beforeTokenEstimate: beforeCallTokens,
                triggerReason: "context_overflow_retry_failed",
                retryAttempt: 1,
              },
            });
            throw retryError;
          }
        }

        recordCompressionReport(input.reportKey, {
          enabled: input.settings.enabled,
          contextEditingEnabled: input.settings.contextEditingEnabled,
          summaryModelAlias: input.summaryModelAlias,
          triggerReason: "model_call_error",
          error: errorSummary(error),
          contextLength: input.settings.budget.contextLength,
          usableInputTokens: input.settings.budget.usableInputTokens,
        });
        throw error;
      }
    },
  });
}

function createSourceWeftPreSummaryContextEditingMiddleware(input: {
  settings: CompressionSettings;
  reportKey?: string;
  traceContext?: TraceContext;
  modelAlias: string;
}) {
  const edit = createSourceWeftToolOutputEdit(input.settings.budget);

  return createMiddleware({
    name: "SourceWeftPreSummaryContextEditing",
    beforeModel: async (state) => {
      if (isAgentStepFinalizing(state)) return;
      const messages = Array.isArray(state.messages)
        ? (state.messages as BaseMessage[])
        : [];
      if (messages.length === 0) {
        return;
      }

      const beforeTokens = estimateSourceWeftMessageTokens(messages);
      const beforeClearedTools = countClearedToolResults(messages);
      if (beforeTokens < input.settings.budget.contextEditingTriggerTokens) {
        return;
      }

      await edit.apply({
        messages,
        countTokens: estimateSourceWeftMessageTokens,
        model: {} as BaseLanguageModel,
      });

      const afterTokens = estimateSourceWeftMessageTokens(messages);
      const prunedToolCount = Math.max(
        0,
        countClearedToolResults(messages) - beforeClearedTools,
      );
      recordCompressionReport(input.reportKey, {
        enabled: input.settings.enabled,
        contextEditingEnabled: input.settings.contextEditingEnabled,
        toolPruned: prunedToolCount > 0 || afterTokens < beforeTokens,
        estimatedInputTokensBefore: beforeTokens,
        estimatedInputTokensAfter: afterTokens,
        retainedMessageCount: messages.length,
        triggerReason: "context_edit_threshold",
        prunedToolCount,
        contextLength: input.settings.budget.contextLength,
        usableInputTokens: input.settings.budget.usableInputTokens,
      });

      await recordCompressionSpan({
        traceContext: input.traceContext,
        enabled: input.settings.traceEnabled,
        operation: "context.edit",
        modelAlias: input.modelAlias,
        metadata: {
          triggerThreshold: input.settings.budget.contextEditingTriggerTokens,
          clearAtLeastTokens:
            input.settings.budget.contextEditingClearAtLeastTokens,
          beforeTokenEstimate: beforeTokens,
          afterTokenEstimate: afterTokens,
          prunedToolCount,
          summaryGenerated: false,
          triggerReason: "context_edit_threshold",
        },
      });
    },
  });
}

export async function createSourceWeftContextCompressionMiddleware(
  input: SourceWeftContextCompressionMiddlewareInput,
): Promise<AgentMiddleware[]> {
  const settings = resolveSettings(input);
  if (!settings.enabled) {
    recordCompressionReport(input.reportKey, {
      enabled: false,
      contextEditingEnabled: false,
      toolPruned: false,
      summarized: false,
      summaryModelAlias: null,
      triggerReason: "disabled",
      contextLength: settings.budget.contextLength,
      usableInputTokens: settings.budget.usableInputTokens,
    });
    return [];
  }

  const middleware: AgentMiddleware[] = [];
  const summaryModelAlias = null;

  middleware.push(
    createSourceWeftCompressionTraceMiddleware({
      settings,
      reportKey: input.reportKey,
      traceContext: input.traceContext,
      modelAlias: input.modelAlias,
      summaryModelAlias,
    }),
  );

  if (settings.contextEditingEnabled) {
    middleware.push(
      createSourceWeftPreSummaryContextEditingMiddleware({
        settings,
        reportKey: input.reportKey,
        traceContext: input.traceContext,
        modelAlias: input.modelAlias,
      }),
    );
  }

  if (settings.contextEditingEnabled) {
    const editing = contextEditingMiddleware({
      edits: [createSourceWeftToolOutputEdit(settings.budget)],
      tokenCountMethod: "approx",
    });
    const editRequest = editing.wrapModelCall;
    middleware.push({
      ...editing,
      wrapModelCall: (request, handler) =>
        isAgentStepFinalizing(request.state)
          ? handler(request)
          : editRequest!(request, handler),
    });
  }

  return middleware;
}
