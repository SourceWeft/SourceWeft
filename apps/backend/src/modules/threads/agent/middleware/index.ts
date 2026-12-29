import { AGENT_TOOL_NAMES } from "@sourceweft/agent-tool-registry";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { AnyBackendProtocol } from "deepagents";
import {
  humanInTheLoopMiddleware,
  todoListMiddleware,
  toolCallLimitMiddleware,
  toolRetryMiddleware,
  type AgentMiddleware,
} from "langchain";
import type { LangChainModelExecutionConfig } from "@sourceweft/model-gateway";
import type { AgentFilesystemMountCapability } from "../filesystem-capabilities";
import { config } from "../../../../shared/config";
import { createAskUserMiddleware } from "./ask-user";
import { createRepeatToolCallReminderMiddleware } from "./repeat-tool-call-reminder";
import {
  createCommandToolChoiceMiddleware,
  type CommandExecutionPolicy,
} from "./command-tool-choice";
import {
  createSourceWeftContextCompressionMiddleware,
  createSourceWeftSummarizationMiddleware,
} from "./context-compression";
import { createKnowledgeFilesystemToolDescriptionMiddleware } from "./filesystem-descriptions";
import {
  createSourceWeftImageHistorySanitizerMiddleware,
  createSourceWeftPrivateToolHistoryScrubMiddleware,
} from "./history-sanitizer";
import { createSourceWeftUnansweredToolCallsMiddleware } from "./unanswered-tool-calls";
import {
  createSourceWeftToolObservabilityMiddleware,
  type SourceWeftToolObservabilityContext,
} from "./tool-observability";
import { createSourceWeftToolErrorMiddleware } from "./tool-error";
import { createSourceWeftToolExecutionTimeoutMiddleware } from "./tool-execution-timeout";
import type { TraceContext } from "../../../llm-observability";
import { createSourceWeftToolCallContextMiddleware } from "./tool-call-context";
import { createSourceWeftToolCallCountChannelsMiddleware } from "./tool-call-count-channels";
import { createSourceWeftStepBudgetMiddleware } from "./step-budget";
import { createSourceWeftModelRetryMiddleware } from "./model-call-observability";
import { createSourceWeftClosingToolGovernanceMiddleware } from "./closing-tool-governance";
import { createRunCreditCapMiddleware } from "./run-credit-cap";
import type { BillingScope } from "../../../../shared/model-gateway/billing/scope";

const RETRYABLE_READ_TOOL_NAMES = [
  AGENT_TOOL_NAMES.searchSources,
  AGENT_TOOL_NAMES.ls,
  AGENT_TOOL_NAMES.glob,
  AGENT_TOOL_NAMES.grep,
  AGENT_TOOL_NAMES.readFile,
  // Read-only history tools: a transient read failure is safe to retry.
  AGENT_TOOL_NAMES.chatSearch,
  AGENT_TOOL_NAMES.chatRead,
];

// Per-turn ceiling on proactive questions so an over-eager model can't stall a
// turn re-prompting the user. exitBehavior "continue" blocks the excess call
// with an error ToolMessage (the model reads it and moves on) rather than
// aborting the turn. Complements the <asking_the_user> prompt policy and the
// generic repeat-tool-call reminder.
const ASK_USER_RUN_LIMIT = 3;

function askUserMiddleware(allowed = true): AgentMiddleware[] {
  // `allowed` is false for a turn nobody attends: there is no one to answer.
  if (!allowed || !config.chat.agent.askUserEnabled) {
    return [];
  }
  return [
    createAskUserMiddleware(),
    toolCallLimitMiddleware({
      toolName: AGENT_TOOL_NAMES.askUser,
      runLimit: ASK_USER_RUN_LIMIT,
      exitBehavior: "continue",
    }),
  ];
}

export type SourceWeftAgentMiddlewareStackInput = {
  backend: AnyBackendProtocol;
  chatProfileConfig?: unknown;
  commandExecutionPolicy?: CommandExecutionPolicy;
  interruptOn?: Parameters<typeof humanInTheLoopMiddleware>[0]["interruptOn"];
  /** False leaves the `askUser` tool out (an unattended turn). Default true. */
  askUser?: boolean;
  /**
   * Whether long-term memory applies to this turn (computed at assembly). When
   * false, memory tool arguments and results are scrubbed from the model and
   * summarizer input so a non-creator or a shared thread never sees them.
   */
  memoryEligible?: boolean;
  /**
   * Whether a browser is bound on this turn (Issue #810). When false the
   * browser tools' page text is scrubbed from the model request too; when true
   * the model keeps the page it is driving, independent of memory eligibility.
   */
  browserBound?: boolean;
  /**
   * Whether text read by `read_current_page` stays in the model request (Issue
   * #793): true only on the creator's attended, private, unshared, top-level
   * chat, whether or not this turn came from the side panel. Default false.
   */
  currentPageVisible?: boolean;
  /** False leaves `write_todos` and its prompt out (a Router). Default true. */
  todoList?: boolean;
  contextCompressionReportKey?: string;
  execution?: LangChainModelExecutionConfig;
  extraMiddleware?: AgentMiddleware[];
  filesystemMounts: AgentFilesystemMountCapability[];
  gatewayConfigId?: string | null;
  modelAlias: string;
  model: BaseLanguageModel;
  toolObservabilityContext?: SourceWeftToolObservabilityContext;
  traceContext?: TraceContext;
  /** Durable run row id keying the step-budget wall clock (not the trace id). */
  runId?: string | null;
  /** Run start origin for the step-budget wall clock (epoch ms). */
  turnStartedAtMs?: number | null;
  /**
   * Host-set credit ceiling for this run (e.g. a ticket's worker-run budget).
   * Undefined leaves the run uncapped. The threads module has no notion of
   * what set it; see `StreamThreadEventInput.creditCap`.
   */
  creditCap?: number;
  /** Reads the turn's billing scope; see run-credit-cap.ts. */
  getBillingScope?: () => BillingScope | undefined;
};

export type SourceWeftSubagentMiddlewareStackInput = {
  interruptOn?: Parameters<typeof humanInTheLoopMiddleware>[0]["interruptOn"];
  /** False leaves the `askUser` tool out (an unattended turn). Default true. */
  askUser?: boolean;
  backend: AnyBackendProtocol;
  chatProfileConfig?: unknown;
  model: BaseLanguageModel;
  toolObservabilityContext?: SourceWeftToolObservabilityContext;
  traceContext?: TraceContext;
  /** Durable run row id keying the step-budget wall clock (not the trace id). */
  runId?: string | null;
  /** Root run start origin; child scopes share the run's wall clock. */
  turnStartedAtMs?: number | null;
  /**
   * Host-set credit ceiling for this run; see
   * `SourceWeftAgentMiddlewareStackInput.creditCap`. A subagent's model calls
   * settle into the same shared `BillingScope` as the root graph's, so the
   * cap must gate them too — otherwise a run can overshoot it by a whole
   * delegated subagent's step budget before the root graph gets to check again.
   */
  creditCap?: number;
  /** Reads the turn's billing scope; see run-credit-cap.ts. */
  getBillingScope?: () => BillingScope | undefined;
};

/**
 * Fresh middleware instances for each child graph. Deep Agents only propagates
 * same-name replacements into its built-in general-purpose child, and custom
 * children do not inherit parent middleware, so child governance is explicit.
 */
export function createSourceWeftSubagentMiddlewareStack(
  input: SourceWeftSubagentMiddlewareStackInput,
): AgentMiddleware[] {
  const stepBudget = createSourceWeftStepBudgetMiddleware({
    userMessageId: input.toolObservabilityContext?.userMessageId,
    runId: input.runId,
    turnStartedAtMs: input.turnStartedAtMs,
  });
  return [
    // Declares the tool-call count channels on every stack: the step budget
    // resets them even when no toolCallLimitMiddleware is mounted.
    createSourceWeftToolCallCountChannelsMiddleware(),
    stepBudget.governance,
    stepBudget.toolCallRepair,
    ...(input.interruptOn
      ? [
          stepBudget.guardAfterModel(
            humanInTheLoopMiddleware({ interruptOn: input.interruptOn }),
          ),
        ]
      : []),
    ...(input.creditCap != null
      ? [
          createRunCreditCapMiddleware({
            capCredits: input.creditCap,
            getScope: input.getBillingScope ?? (() => undefined),
          }),
        ]
      : []),
    createSourceWeftToolCallContextMiddleware({
      subagentType: input.toolObservabilityContext?.subagentType,
    }),
    // Sub-agents may also ask the user. The interrupt bubbles up to the parent
    // graph's updates stream; the resume is keyed by interrupt id so it targets
    // the correct nested/parallel task. Same flag + per-turn cap as the root.
    ...askUserMiddleware(input.askUser),
    createRepeatToolCallReminderMiddleware(),
    createSourceWeftToolErrorMiddleware(),
    createSourceWeftToolObservabilityMiddleware({
      context: input.toolObservabilityContext,
      traceContext: input.traceContext,
    }),
    createSourceWeftToolExecutionTimeoutMiddleware(),
    toolRetryMiddleware({
      tools: RETRYABLE_READ_TOOL_NAMES,
      onFailure: "error",
    }),
    // Sub-agents are never memory-eligible; always scrub. Placed outside the
    // summarization middleware so the summarizer reads scrubbed history too.
    createSourceWeftPrivateToolHistoryScrubMiddleware({
      memoryEligible: false,
    }),
    createSourceWeftSummarizationMiddleware({
      userMessageId: input.toolObservabilityContext?.userMessageId,
      backend: input.backend,
      chatProfileConfig: input.chatProfileConfig,
      model: input.model,
    }),
    // Innermost request rewrite, so it sees the history after summarization.
    createSourceWeftUnansweredToolCallsMiddleware(),
    // Bounded same-step retry (scope + LangChain retry + per-attempt observer;
    // order is load-bearing, see model-call-observability.ts).
    ...createSourceWeftModelRetryMiddleware({
      context: input.toolObservabilityContext,
    }),
    createSourceWeftClosingToolGovernanceMiddleware({
      userMessageId: input.toolObservabilityContext?.userMessageId,
    }),
    stepBudget.finalization,
  ].map((middleware) =>
    [
      "SummarizationMiddleware",
      "SourceWeftContextCompressionTrace",
      "SourceWeftPreSummaryContextEditing",
      "ContextEditingMiddleware",
      "SourceWeftCommandToolChoice",
      "SourceWeftRunStepFinalization",
      "SourceWeftClosingToolGovernance",
    ].includes(middleware.name)
      ? stepBudget.attachBudgetState(middleware)
      : middleware,
  );
}

export async function createSourceWeftAgentMiddlewareStack(
  input: SourceWeftAgentMiddlewareStackInput,
): Promise<AgentMiddleware[]> {
  const stepBudget = createSourceWeftStepBudgetMiddleware({
    userMessageId: input.toolObservabilityContext?.userMessageId,
    runId: input.runId,
    turnStartedAtMs: input.turnStartedAtMs,
  });
  const contextCompressionMiddleware =
    await createSourceWeftContextCompressionMiddleware({
      modelAlias: input.modelAlias,
      gatewayConfigId: input.gatewayConfigId,
      execution: input.execution,
      chatProfileConfig: input.chatProfileConfig,
      reportKey: input.contextCompressionReportKey,
      traceContext: input.traceContext,
    });

  return [
    // Declares the tool-call count channels on every stack: the step budget
    // resets them even when no toolCallLimitMiddleware is mounted.
    createSourceWeftToolCallCountChannelsMiddleware(),
    stepBudget.governance,
    stepBudget.toolCallRepair,
    ...(input.interruptOn
      ? [
          stepBudget.guardAfterModel(
            humanInTheLoopMiddleware({ interruptOn: input.interruptOn }),
          ),
        ]
      : []),
    ...(input.creditCap != null
      ? [
          createRunCreditCapMiddleware({
            capCredits: input.creditCap,
            getScope: input.getBillingScope ?? (() => undefined),
          }),
        ]
      : []),
    createSourceWeftToolCallContextMiddleware(),
    // deepagents >=1.12 no longer includes the todo middleware by default;
    // tool tracking and the todo panel depend on the write_todos tool.
    ...(input.todoList === false ? [] : [todoListMiddleware()]),
    // Proactive `askUser` (+ a per-turn call cap). Enabled by default; see
    // config.chat.agent.askUserEnabled. Also added to the sub-agent stack.
    ...askUserMiddleware(input.askUser),
    // Generic advisory loop guard for all tools (nudges out of identical-call
    // loops; complements the askUser cap). Never blocks a call.
    createRepeatToolCallReminderMiddleware(),
    createSourceWeftImageHistorySanitizerMiddleware(),
    createKnowledgeFilesystemToolDescriptionMiddleware({
      mounts: input.filesystemMounts,
    }),
    ...(input.commandExecutionPolicy
      ? [createCommandToolChoiceMiddleware(input.commandExecutionPolicy)]
      : []),
    createSourceWeftToolErrorMiddleware(),
    createSourceWeftToolObservabilityMiddleware({
      context: input.toolObservabilityContext,
      traceContext: input.traceContext,
    }),
    createSourceWeftToolExecutionTimeoutMiddleware(),
    toolRetryMiddleware({
      tools: RETRYABLE_READ_TOOL_NAMES,
      onFailure: "error",
    }),
    // A turn that long-term memory does not apply to must not send the
    // creator's memory — or text from their other private chats (chat_search /
    // chat_read) — to the model, or let the summarizer copy it into a new
    // summary. Outside the summarization middleware so it reads scrubbed history
    // too; it only rewrites the model request, never the checkpoint.
    createSourceWeftPrivateToolHistoryScrubMiddleware({
      memoryEligible: input.memoryEligible === true,
      browserBound: input.browserBound === true,
      currentPageVisible: input.currentPageVisible === true,
    }),
    // Deep Agents merges same-named middleware by replacement. This takes the
    // place of its generic SummarizationMiddleware while retaining native
    // checkpoint/history offloading semantics.
    createSourceWeftSummarizationMiddleware({
      userMessageId: input.toolObservabilityContext?.userMessageId,
      backend: input.backend,
      chatProfileConfig: input.chatProfileConfig,
      model: input.model,
    }),
    ...contextCompressionMiddleware,
    // Innermost request rewrite, so it sees the history after summarization.
    createSourceWeftUnansweredToolCallsMiddleware(),
    // Bounded same-step retry (scope + LangChain retry + per-attempt observer;
    // order is load-bearing, see model-call-observability.ts).
    ...createSourceWeftModelRetryMiddleware({
      context: input.toolObservabilityContext,
    }),
    ...(input.extraMiddleware ?? []),
    createSourceWeftClosingToolGovernanceMiddleware({
      userMessageId: input.toolObservabilityContext?.userMessageId,
    }),
    stepBudget.finalization,
  ].map((middleware) =>
    [
      "SummarizationMiddleware",
      "SourceWeftContextCompressionTrace",
      "SourceWeftPreSummaryContextEditing",
      "ContextEditingMiddleware",
      "SourceWeftCommandToolChoice",
      "SourceWeftRunStepFinalization",
      "SourceWeftClosingToolGovernance",
    ].includes(middleware.name)
      ? stepBudget.attachBudgetState(middleware)
      : middleware,
  );
}

export {
  createCommandToolChoiceMiddleware,
  forcedToolChoice,
  hasToolCallNamed,
  messageToolCalls,
  type CommandExecutionPolicy,
} from "./command-tool-choice";
export {
  createSourceWeftContextCompressionMiddleware,
  createSourceWeftSummarizationMiddleware,
} from "./context-compression";
export {
  RUN_CREDIT_CAP_EXCEEDED,
  createRunCreditCapMiddleware,
} from "./run-credit-cap";
export { createKnowledgeFilesystemToolDescriptionMiddleware } from "./filesystem-descriptions";
export {
  createSourceWeftImageHistorySanitizerMiddleware,
  createSourceWeftPrivateToolHistoryScrubMiddleware,
  privateToolScrubScopeForTurn,
  sanitizeMessagesForHistory,
  scrubPrivateToolHistory,
} from "./history-sanitizer";
export {
  createSourceWeftToolErrorMiddleware,
  formatSourceWeftToolError,
} from "./tool-error";
export {
  createSourceWeftToolObservabilityMiddleware,
  type SourceWeftToolObservabilityContext,
} from "./tool-observability";
export {
  createSourceWeftToolCallContextMiddleware,
  currentSourceWeftToolCallContext,
  currentSourceWeftToolCallId,
  currentSourceWeftToolInvocationSignal,
  runWithSourceWeftToolInvocationSignal,
} from "./tool-call-context";
export {
  AGENT_TOOL_EXECUTION_TIMEOUT_CODE,
  AGENT_TOOL_HOST_EXECUTION_TIMEOUT_MAX_MS,
  AGENT_TOOL_TERMINATION_GRACE_MS,
  AGENT_TOOL_TERMINATION_UNKNOWN_CODE,
  AgentToolExecutionTimeoutError,
  AgentToolTerminationUnknownError,
  createSourceWeftToolExecutionTimeoutMiddleware,
  findAgentToolTerminationUnknownReason,
  isAgentToolExecutionTimeoutReason,
  isAgentToolTerminationUnknownReason,
  type AgentToolExecutionTimeoutReason,
  type AgentToolTerminationUnknownReason,
  type SourceWeftToolExecutionTimeoutMiddlewareInput,
} from "./tool-execution-timeout";
