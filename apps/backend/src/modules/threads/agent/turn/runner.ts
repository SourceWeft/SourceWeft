import { agentStateUpdateError } from "./state-update-error";
import { toObjectRecord } from "../../../../shared/records";
import { Command } from "@langchain/langgraph";
import { ContentError } from "../../../content/errors";
import { logger } from "../../../../shared/logger";

import type { LlmExecutionConfig } from "../../../content/model-gateway-audit";
import type { ContentBillingPort } from "../../../content/billing-port";
import type { BillingScope } from "../../../../shared/model-gateway/index";
import type { TraceContext } from "../../../llm-observability";
import type { AgentCheckpointRef, PreparedThreadTurn } from "../..";
import type { RunCancellationGate } from "../../run-cancellation";
import {
  checkpointRefFromConfig,
  getAgentHeadStateOrNull,
  getAgentStateOrNull,
  type AgentRunnableConfig,
} from "./checkpoint";
import { handleCustomStreamChunk } from "./custom-stream-handler";
import { buildFinalOutcome } from "./final-outcome";
import {
  selectAgentStepStop,
  selectAgentRunProgress,
  AgentStepSummaryError,
} from "../middleware/step-budget";
import {
  applyVerifiedAgentStepStop,
  assertAgentStepStopNotCancelled,
  captureAgentStepFailureCheckpoint,
} from "./step-stop-outcome";
import { handleAskUserStreamChunk } from "./ask-user-stream-handler";
import {
  handleCurrentPageStreamChunk,
  payloadHasCurrentPageInterrupt,
} from "./current-page-stream-handler";
import { payloadHasAskUserInterrupt } from "../middleware/ask-user";
import {
  handleHitlStreamChunk,
  type HitlStreamHandlerResult,
} from "./hitl-stream-handler";
import { handleMessagesStreamChunk } from "./message-stream-handler";
import { handleToolArgDeltaChunk } from "./tool-arg-stream-handler";
import {
  isSubagentNamespace,
  recordToolCallNamespace,
  resolveToolProducer,
} from "./subagent-namespace";
import {
  attachChildThreadToTaskOutput,
  createSubagentProjector,
  readTaskReport,
  seedChildCheckpointWith,
  TASK_TOOL_NAME,
} from "./subagent-projection";
import {
  adaptMessagesEvent,
  adaptToolArgDelta,
  adaptToolsEvent,
  createAssistantMessageFilter,
  interruptsToLegacyUpdatesPayload,
  isSerializedInterruptMessage,
  unwrapCustomEvent,
  adoptV3RunStream,
  type V3RunStream,
} from "./v3-protocol";
import {
  handleToolEventStreamChunk,
  handleToolEndStreamChunk,
  handleToolErrorStreamChunk,
  handleToolStartStreamChunk,
} from "./tool-stream-handler";
import type { DeepAgentTurnEvent } from "./events";
export type { DeepAgentTurnEvent, DeepAgentTurnOutcome } from "./events";
import { resolveToolsStreamToolCall } from "./tool-tracker";
import { commandResumeFromToolApprovalResume } from "./hitl-handler";
export {
  normalizeGeneratedImageProgressEvent,
  normalizeGeneratedPresentationProgressEvent,
} from "./progress-events";
import { openTurnBillingScope } from "./turn-billing-scope";
import { buildMcpUnavailableStep } from "./mcp-unavailable-step";
import {
  buildToolCollection,
  buildRuntimePromptContext,
  resolveBrowserTurnForPreparedTurn,
  buildFilesystemBackend,
  buildSandboxRuntimeForPreparedTurn,
  buildThreadAgentAssembly,
  prefetchSandboxForPreparedTurn,
  unavailableMcpInstallsForTurn,
  type ToolCollection,
  type ThreadAgentAssembly,
} from "./turn-assembly";
import { continuedCitationsEvent } from "./citation-tracker";
import { createTurnRuntime } from "./turn-runtime";

const MAX_AUTO_APPROVED_SANDBOX_HITL_RESUMES = 8;

export async function* invokeDeepAgentTurn(input: {
  prepared: PreparedThreadTurn;
  billing: ContentBillingPort;
  llm?: LlmExecutionConfig;
  traceContext?: TraceContext;
  operation?: "chat.stream" | "chat.complete";
  /**
   * Hands the turn's billing scope to the caller as soon as it exists.
   *
   * The caller needs it on the failure path: when a turn throws partway
   * through, no outcome is ever produced, and the scope is the only thing still
   * holding what was already metered.
   */
  onBillingScope?: (scope: BillingScope) => void;
  /**
   * Refuses capability writes once the run is cancelled. The durable worker
   * builds it from the run's cancel poll; absent on paths with no run.
   */
  runCancellation?: RunCancellationGate;
  /**
   * Aborts the LLM stream (and signal-aware tools) mid-turn on cancel. Threaded
   * into `agent.stream`'s runConfig so a Stop interrupts work rather than only
   * blocking its output.
   */
  abortSignal?: AbortSignal;
}): AsyncGenerator<DeepAgentTurnEvent> {
  const runtime = createTurnRuntime({ prepared: input.prepared });
  const continuedCitations = continuedCitationsEvent({
    prepared: input.prepared,
    getNewCitationSnapshot: runtime.getNewCitationSnapshot,
  });
  if (continuedCitations) {
    yield continuedCitations;
  }
  const { toolCallsById, toolCallOrder, resolveToolCallSequence } = runtime;

  // Maps each streamed tool event's subgraph namespace to its tool call id, so a
  // `task` delegate's child tool events can be correlated back to the parent
  // `task` call (its namespace is the child's parent prefix). Persists across the
  // streamLoop restarts a HITL resume triggers. Only populated under
  // `subgraphs: true`; empty otherwise.
  const taskCallIdByNamespaceKey = new Map<string, string>();

  // Declare variables that need to be accessible in finally and after try/finally
  let mcpToolRuntime!: ToolCollection["mcpToolRuntime"];
  let agent!: ThreadAgentAssembly["agent"];
  // Projects each `task` delegate's run into a child thread (persistence only;
  // see subagent-projection.ts). The seed closure reads `agent` lazily: the
  // graph exists by the time any delegate finishes.
  const projector = createSubagentProjector({
    prepared: input.prepared,
    toolTraces: toolCallsById,
    seedCheckpoint: (seed) => seedChildCheckpointWith(agent)(seed),
  });
  let beforeAssistantCheckpoint: AgentCheckpointRef | null = null;
  let beforeInputCheckpoint: AgentCheckpointRef | null = null;
  let finalCheckpoint: AgentCheckpointRef | null = null;
  let runConfig!: ThreadAgentAssembly["runConfig"];
  let sandboxRuntime: Awaited<
    ReturnType<typeof buildSandboxRuntimeForPreparedTurn>
  > = null;

  try {
    const filesystemBackend = buildFilesystemBackend({
      prepared: input.prepared,
      runtime,
    });
    sandboxRuntime = await buildSandboxRuntimeForPreparedTurn({
      prepared: input.prepared,
      filesystemBackend,
    });
    // Overlap the cloud sandbox cold start with the rest of the assembly and
    // the model's first decision; see prefetchSandboxForPreparedTurn.
    prefetchSandboxForPreparedTurn({
      prepared: input.prepared,
      sandboxRuntime,
      signal: input.abortSignal,
    });
    const toolCollection = await buildToolCollection({
      prepared: input.prepared,
      billing: input.billing,
      filesystemBackend,
      llm: input.llm,
      traceContext: input.traceContext,
      runtime,
      sandboxRuntime,
      runCancellation: input.runCancellation,
    });
    const { connectorToolContext, mcpToolRuntime: mcpRuntime } = toolCollection;
    mcpToolRuntime = mcpRuntime;
    for (const tool of toolCollection.mcpTools) {
      const display = toObjectRecord(tool.metadata?.sourceweftMcpDisplay);
      if (
        display &&
        typeof display.serverName === "string" &&
        typeof display.toolName === "string"
      ) {
        runtime.mcpDisplayByToolName.set(tool.name, {
          serverName: display.serverName,
          toolName: display.toolName,
        });
      }
    }
    const unavailableMcpInstalls = unavailableMcpInstallsForTurn(
      input.prepared,
      toolCollection,
    );
    if (unavailableMcpInstalls.length > 0) {
      yield {
        type: "thinking-step",
        step: runtime.setThinkingStep(
          buildMcpUnavailableStep(unavailableMcpInstalls),
        ),
      };
    }
    // Resolved once for the prompt and the tool assembly. A resumed run that
    // just read the side panel's page marks the chat first, so this turn's
    // outward sends already need approval (Issue #793).
    const browserTurn = await resolveBrowserTurnForPreparedTurn(input.prepared);
    const runtimePromptContext = await buildRuntimePromptContext({
      prepared: input.prepared,
      toolCollection,
      sandboxRuntime,
      browserTurn,
    });

    // The scope spans the whole turn: agent creation, the initial stream, every
    // tool-boundary re-entry, and HITL resumptions all settle against it.
    const billedModel = await openTurnBillingScope({
      prepared: input.prepared,
      billing: input.billing,
      llm: input.llm,
      traceContext: input.traceContext,
      runtime,
    });
    if (runtime.billingScope) {
      input.onBillingScope?.(runtime.billingScope);
    }

    const agentAssembly = await buildThreadAgentAssembly({
      prepared: input.prepared,
      llm: input.llm,
      traceContext: input.traceContext,
      toolCollection,
      filesystemBackend,
      sandboxRuntime,
      runtimePrompt: runtimePromptContext.runtimePrompt,
      model: billedModel,
      abortSignal: input.abortSignal,
      getBillingScope: () => runtime.billingScope ?? undefined,
      browserTurn,
    });
    const {
      agent: assembledAgent,
      agentMessages,
      baseConfig,
      runConfig: assembledRunConfig,
      runAgentStream,
    } = agentAssembly;
    agent = assembledAgent;
    runConfig = assembledRunConfig;
    const beforeInputState =
      input.prepared.agentMode === "continue"
        ? await getAgentStateOrNull(agent, baseConfig as AgentRunnableConfig)
        : null;
    beforeInputCheckpoint =
      input.prepared.agentMode === "fork"
        ? input.prepared.agentBaseCheckpoint
        : checkpointRefFromConfig(
            (beforeInputState as { config?: unknown } | null)?.config,
          );
    beforeAssistantCheckpoint =
      input.prepared.agentMode === "replay"
        ? input.prepared.agentBaseCheckpoint
        : null;
    finalCheckpoint = null;

    const suppressModelReasoning = input.llm?.thinking?.mode === "off";

    let stream: V3RunStream =
      input.prepared.agentMode === "replay"
        ? input.prepared.toolApprovalResume
          ? adoptV3RunStream(
              await agent.streamEvents(
                new Command({
                  resume: commandResumeFromToolApprovalResume(
                    input.prepared.toolApprovalResume,
                  ),
                }),
                { ...(runConfig as object), version: "v3" } as never,
              ),
            )
          : (() => {
              throw new ContentError(
                400,
                "AGENT_HITL_RESUME_REQUIRED",
                "DeepAgents HITL replay requires a resume decision payload.",
              );
            })()
        : adoptV3RunStream(await runAgentStream(agentMessages));
    // v3 `tool-finished`/`tool-error` events omit the tool name; the adapter
    // recovers it from this map, populated on each `tool-started`.
    const toolNameByCallId = new Map<string, string>();
    // Messages a middleware adds to the conversation (a pinned skill's
    // instructions) stream through `messages` too; only the model's are output.
    const isAssistantMessageEvent = createAssistantMessageFilter();
    let autoApprovedHitlResumeCount = 0;
    const maxAutoApprovedHitlResumes = Math.max(
      1,
      input.prepared.toolApprovalResume?.sourceweft?.connectorActions?.length ??
        0,
      input.prepared.toolApprovalResume?.sourceweft?.sandboxActions?.length
        ? MAX_AUTO_APPROVED_SANDBOX_HITL_RESUMES
        : 0,
    );
    streamLoop: while (true) {
      for await (const protocolEvent of stream) {
        const method = protocolEvent?.method;
        if (typeof method !== "string") {
          continue;
        }
        // v3 ProtocolEvent: `{ method, params: { namespace, node, data } }`.
        // `namespace` keeps the old `subgraphs: true` scheme
        // (`["tools:<branchId>", …]`), so sub-agent grouping is unchanged.
        const namespace = Array.isArray(protocolEvent.params?.namespace)
          ? (protocolEvent.params?.namespace as unknown[])
          : [];
        const data = protocolEvent.params?.data;
        if (
          method === "messages" &&
          !isAssistantMessageEvent(namespace, data)
        ) {
          continue;
        }

        // A `task` delegate's events reach the client only to group its tool
        // cards. Every other sub-agent event (model text, reasoning, checkpoints,
        // interrupts) is dropped here so a delegate can never pollute the main
        // answer or the parent's bookkeeping. Main-agent events (depth < 2) always
        // pass through. A delegate's model events are folded into its child-thread
        // projection before being dropped — persistence only, never a client event.
        const subagentEvent = isSubagentNamespace(namespace);
        if (subagentEvent && method !== "tools") {
          if (method === "messages") {
            projector.observeMessages(namespace, data);
          }
          continue;
        }

        if (method === "messages") {
          for (const payload of adaptMessagesEvent(data)) {
            yield* handleMessagesStreamChunk({
              payload,
              commandSuccessCriteria: input.prepared.commandSuccessCriteria,
              runtime,
              suppressModelReasoning,
              prepared: input.prepared,
              billing: input.billing,
              llm: input.llm,
              operation: input.operation ?? "chat.stream",
            });
          }
          // Additively surface incremental write_file `content` from the same
          // messages stream (subagent messages are already dropped above, so
          // this only streams the main agent's code authoring).
          const argDelta = adaptToolArgDelta(data);
          if (argDelta) {
            yield* handleToolArgDeltaChunk({ delta: argDelta, runtime });
          }
          continue;
        }

        if (method === "custom") {
          yield* handleCustomStreamChunk({
            payload: unwrapCustomEvent(data),
            runtime,
          });
          continue;
        }

        if (method !== "tools") {
          // `updates` and `checkpoints` carry no client-facing events under v3:
          // interrupts are read from `run.interrupts` after the stream drains,
          // and the final checkpoint is resolved authoritatively via `getState`.
          continue;
        }

        const legacyToolPayload = adaptToolsEvent(data, toolNameByCallId);
        if (!legacyToolPayload) {
          continue;
        }
        // An interrupt passing through a tool (`askUser` waiting for an answer,
        // or a `task` whose delegate waits for approval) is a pause, not a
        // failure: the call stays running and the post-drain interrupt handling
        // below records the pause. A paused `task` keeps its child thread so the
        // resumed call continues there.
        if (
          legacyToolPayload.event === "on_tool_error" &&
          isSerializedInterruptMessage(legacyToolPayload.error)
        ) {
          if (!subagentEvent && legacyToolPayload.name === TASK_TOOL_NAME) {
            projector.pauseTask(String(legacyToolPayload.toolCallId));
          }
          continue;
        }
        // Child-thread projection of `task` delegates. A delegate's own tool
        // events feed its transcript; the parent's `task` call opens the child
        // thread on start and, on finish, persists the transcript and tags the
        // result with the child thread id (the only visible trace of projection,
        // riding on the existing tool-result payload).
        if (subagentEvent) {
          projector.observeTool(namespace, legacyToolPayload);
        } else if (legacyToolPayload.name === TASK_TOOL_NAME) {
          const taskCallId = String(legacyToolPayload.toolCallId);
          if (legacyToolPayload.event === "on_tool_start") {
            projector.startTask({
              taskCallId,
              namespace,
              input: legacyToolPayload.input,
            });
          } else if (
            legacyToolPayload.event === "on_tool_end" ||
            legacyToolPayload.event === "on_tool_error"
          ) {
            const finished = legacyToolPayload.event === "on_tool_end";
            const childThreadId = await projector.finishTask({
              taskCallId,
              report: finished
                ? readTaskReport(legacyToolPayload.output)
                : null,
              failed: !finished,
            });
            if (childThreadId && finished) {
              legacyToolPayload.output = attachChildThreadToTaskOutput(
                legacyToolPayload.output,
                childThreadId,
              );
            }
          }
        }
        const producer = subagentEvent
          ? resolveToolProducer(namespace, {
              toolCallsById,
              taskCallIdByNamespaceKey,
            })
          : undefined;
        const toolCallSnapshot = resolveToolsStreamToolCall({
          pendingToolStreamsByRunId: runtime.pendingToolStreamsByRunId,
          payload: legacyToolPayload,
          ...(producer ? { producer } : {}),
          resolveToolCallSequence,
          toolCallOrder,
          toolCallsById,
        });
        if (!toolCallSnapshot) {
          continue;
        }
        // Remember this event's namespace → tool call id (main events included),
        // so a later child event can resolve its parent `task` call by prefix.
        recordToolCallNamespace(
          namespace,
          toolCallSnapshot.toolCallId,
          taskCallIdByNamespaceKey,
        );
        const { event } = toolCallSnapshot;

        if (event === "on_tool_start") {
          yield* handleToolStartStreamChunk({
            prepared: input.prepared,
            runtime,
            snapshot: toolCallSnapshot,
            traceContext: input.traceContext,
          });
          continue;
        }

        if (event === "on_tool_event") {
          yield* handleToolEventStreamChunk({
            runtime,
            snapshot: toolCallSnapshot,
          });
          continue;
        }

        if (event === "on_tool_end") {
          yield* handleToolEndStreamChunk({
            prepared: input.prepared,
            runtime,
            snapshot: toolCallSnapshot,
            traceContext: input.traceContext,
            ...(sandboxRuntime
              ? {
                  getSandboxOperationTimeline:
                    sandboxRuntime.getOperationTimeline,
                }
              : {}),
          });
          continue;
        }

        if (event === "on_tool_error") {
          yield* handleToolErrorStreamChunk({
            prepared: input.prepared,
            runtime,
            snapshot: toolCallSnapshot,
            traceContext: input.traceContext,
            ...(sandboxRuntime
              ? {
                  getSandboxOperationTimeline:
                    sandboxRuntime.getOperationTimeline,
                }
              : {}),
          });
        }
      }

      // The stream drained. v3 surfaces interrupts as terminal state rather than
      // a mid-stream `updates` chunk, so handle HITL/askUser here. The final
      // checkpoint is read from `getState` (v3 `checkpoints` events don't carry
      // thread_id/checkpoint_ns).
      // The completed graph output is the same invocation's authoritative
      // values, even if a later checkpoint read fails. Its rejection must stay
      // visible; a failed summary cannot become an ordinary successful answer.
      const graphOutput = stream.interrupted ? undefined : await stream.output;
      if (stream.interrupted) {
        projector.pauseOpenTasks();
      }
      const headState = await getAgentHeadStateOrNull(
        agent,
        runConfig as AgentRunnableConfig,
      );
      finalCheckpoint =
        checkpointRefFromConfig(
          (headState as { config?: unknown } | null)?.config,
        ) ?? finalCheckpoint;

      if (stream.interrupted && stream.interrupts.length > 0) {
        const interruptPayload = interruptsToLegacyUpdatesPayload(
          stream.interrupts,
        );
        // A question interrupt (askUser calling `interrupt()`) has no
        // actionRequests/reviewConfigs, so the approval handler would treat it as
        // "continue" and strand the checkpoint. Route it first.
        if (payloadHasCurrentPageInterrupt(interruptPayload)) {
          // read_current_page waiting for the page beside the side panel: the
          // same kind of pause as a question, with its own request (#793).
          const pageResult = yield* handleCurrentPageStreamChunk({
            agent,
            beforeInputCheckpoint,
            finalCheckpoint,
            payload: interruptPayload,
            runConfig,
            runtime,
            threadId: input.prepared.thread.id,
            userId: input.prepared.userId,
            workspaceId: input.prepared.workspace.id,
          });
          if (pageResult.kind === "done") {
            return;
          }
        } else if (payloadHasAskUserInterrupt(interruptPayload)) {
          const askUserResult = yield* handleAskUserStreamChunk({
            agent,
            beforeInputCheckpoint,
            finalCheckpoint,
            payload: interruptPayload,
            runConfig,
            runtime,
            threadId: input.prepared.thread.id,
            userId: input.prepared.userId,
            workspaceId: input.prepared.workspace.id,
          });
          if (askUserResult.kind === "done") {
            return;
          }
        } else {
          const result: HitlStreamHandlerResult = yield* handleHitlStreamChunk({
            agent,
            autoApprovedHitlResumeCount,
            beforeAssistantCheckpoint,
            beforeInputCheckpoint,
            billing: input.billing,
            connectorToolContext,
            finalCheckpoint,
            llm: input.llm,
            maxAutoApprovedHitlResumes,
            prepared: input.prepared,
            payload: interruptPayload,
            runConfig,
            runtime,
            threadId: input.prepared.thread.id,
            userId: input.prepared.userId,
            workspaceId: input.prepared.workspace.id,
            browserOutwardGatedToolNames:
              agentAssembly.browserOutwardGatedToolNames,
          });
          if (result.kind === "replace-stream") {
            stream = result.stream;
            finalCheckpoint = result.finalCheckpoint;
            beforeAssistantCheckpoint = result.beforeAssistantCheckpoint;
            autoApprovedHitlResumeCount = result.autoApprovedHitlResumeCount;
            continue streamLoop;
          }
          if (result.kind === "done") {
            return;
          }
        }
      }
      if (!stream.interrupted) {
        const selectionInput = {
          userMessageId: input.prepared.userMessage.id,
          config: runConfig,
        };
        const progress =
          selectAgentRunProgress(graphOutput, selectionInput) ??
          selectAgentRunProgress(headState, selectionInput);
        if (progress) runtime.agentRunProgress = progress;
        const selected =
          selectAgentStepStop(graphOutput, selectionInput) ??
          selectAgentStepStop(headState, selectionInput);
        if (selected) {
          await assertAgentStepStopNotCancelled(input);
          if (!finalCheckpoint) {
            throw new AgentStepSummaryError(selected.agentRunStop, {
              cause: new Error(
                "The step-limit summary checkpoint is unavailable",
              ),
            });
          }
          applyVerifiedAgentStepStop(runtime, selected);
        }
      }
      break;
    }
  } catch (error) {
    const stateFailure = agentStateUpdateError(error);
    const stepFailure = await captureAgentStepFailureCheckpoint({
      ...input,
      error: stateFailure ?? error,
      beforeInput: beforeInputCheckpoint,
      beforeAssistant: beforeAssistantCheckpoint,
      readCurrentCheckpoint: async () => {
        if (!agent || !runConfig) return null;
        const head = await getAgentHeadStateOrNull(agent, runConfig);
        return checkpointRefFromConfig(
          (head as { config?: unknown } | null)?.config,
        );
      },
    });
    throw stepFailure ?? stateFailure ?? error;
  } finally {
    // Projection writes are best-effort but must land before the turn ends,
    // so a child thread is complete by the time the parent's finish is sent.
    try {
      await projector.flush();
    } catch (error) {
      logger.warn("Failed to flush sub-agent thread projection", {
        workspaceId: input.prepared.workspace.id,
        threadId: input.prepared.thread.id,
        userId: input.prepared.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await mcpToolRuntime?.close();
    } catch (error) {
      logger.warn("Failed to close MCP tool runtime after agent turn", {
        workspaceId: input.prepared.workspace.id,
        threadId: input.prepared.thread.id,
        userId: input.prepared.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  yield* buildFinalOutcome({
    agent,
    beforeAssistantCheckpoint,
    beforeInputCheckpoint,
    finalCheckpoint,
    prepared: input.prepared,
    runConfig,
    runtime,
  });
}
