/**
 * Parks a turn on a tool that paused itself with `interrupt()` to wait for the
 * person: `askUser` waiting for an answer, `read_current_page` waiting for the
 * page beside the side panel. Both end the turn the same way -- close any open
 * text, bind the pause to its checkpoint, show each waiting call as
 * `approval_requested` with its request as output, and finish with a
 * user-paused finish reason the replay route resumes from. Only the request
 * each one shows differs, so that is all its own handler builds.
 */

import type { AgentCheckpointRef, ToolCallTrace } from "../..";
import { finalizeMessageRenderBlocks } from "../../turn/render-blocks";
import { logger } from "../../../../shared/logger";
import {
  resolveHitlInterruptCheckpoint,
  resolvePendingInterruptCheckpoint,
  type AgentRunnableConfig,
} from "./checkpoint";
import type { DeepAgentTurnEvent } from "./events";
import { listThinkingSteps } from "./thinking";
import type { TurnRuntime } from "./turn-runtime";
import type { createThreadAgent } from "..";

type Agent = Awaited<ReturnType<typeof createThreadAgent>>;

export type UserInterruptParkResult = { kind: "continue" } | { kind: "done" };

/** One waiting call, as the person is shown it. */
export type WaitingToolCall = {
  toolCallId: string;
  tool: string;
  input: Record<string, unknown>;
  /** The request the client answers; rides the tool output channel. */
  output: unknown;
  /** Ids only, for the log line saying the turn paused. */
  logFields: Record<string, unknown>;
};

export async function* parkTurnOnUserInterrupt(input: {
  agent: Agent;
  beforeInputCheckpoint: AgentCheckpointRef | null;
  finalCheckpoint: AgentCheckpointRef | null;
  runConfig: AgentRunnableConfig;
  runtime: TurnRuntime;
  threadId: string;
  userId: string;
  workspaceId: string;
  /** What the open text is cut at, on its own boundary. */
  boundary: { toolCallId: string; tool: string };
  finishReason: string;
  /** Log messages for this kind of pause. */
  logs: { paused: string; noCheckpoint: string };
  /** The waiting calls, given the checkpoint the pause is bound to. */
  waitingCalls: (checkpointId: string) => WaitingToolCall[];
}): AsyncGenerator<DeepAgentTurnEvent, UserInterruptParkResult> {
  const { runtime } = input;

  // Close any open assistant text so the request renders on its own boundary.
  runtime.resetReasoningBoundary();
  if (runtime.hasTextSinceLastToolBoundary) {
    yield {
      type: "text-interrupted",
      reason: "tool-call",
      toolCallId: input.boundary.toolCallId,
      tool: input.boundary.tool,
    };
    runtime.assistantContent += "\n";
    runtime.renderBlocks.appendText("\n");
    yield { type: "text-delta", delta: "\n" };
    runtime.hasTextSinceLastToolBoundary = false;
  }

  const interruptCheckpoint = await resolvePendingInterruptCheckpoint({
    agent: input.agent,
    config: input.runConfig,
  });
  const parkCheckpoint = resolveHitlInterruptCheckpoint({
    pendingCheckpoint: interruptCheckpoint,
    observedCheckpoint: input.finalCheckpoint,
  });
  if (!parkCheckpoint) {
    // No checkpoint to bind the answer to — cannot resume. Surface as an error
    // rather than silently stranding the turn.
    logger.error(input.logs.noCheckpoint, {
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      userId: input.userId,
    });
    return { kind: "continue" };
  }

  for (const call of input.waitingCalls(parkCheckpoint.checkpointId)) {
    const { toolCallId, tool } = call;
    const sequence =
      runtime.toolCallsById.get(toolCallId)?.sequence ??
      runtime.resolveToolCallSequence(toolCallId);
    const toolCall: ToolCallTrace = {
      id: toolCallId,
      tool,
      input: call.input,
      output: call.output,
      status: "approval_requested",
      latencyMs: 0,
      error: null,
      sequence,
    };
    if (!runtime.toolCallsById.has(toolCallId)) {
      runtime.toolCallOrder.push(toolCallId);
    }
    runtime.toolCallsById.set(toolCallId, toolCall);
    runtime.renderBlocks.appendTool(toolCallId);

    yield {
      type: "tool-call-start",
      id: toolCallId,
      tool,
      input: call.input,
      toolCall: { ...toolCall, output: null, status: "running" },
    };
    yield {
      type: "tool-call-result",
      id: toolCallId,
      tool,
      input: call.input,
      output: call.output,
      latencyMs: 0,
      toolCall,
    };
    yield {
      type: "tool-call-end",
      id: toolCallId,
      tool,
      latencyMs: 0,
      status: "approval_requested",
      toolCall,
    };
    logger.info(input.logs.paused, {
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      userId: input.userId,
      toolCallId,
      ...call.logFields,
    });
  }

  const finalText = runtime.assistantContent.trim();
  const finalRenderBlocks = finalizeMessageRenderBlocks({
    blocks: runtime.renderBlocks.list(),
    finalText,
  });
  yield {
    type: "done",
    outcome: {
      assistantContent: finalText,
      usage: runtime.billingScope?.totalUsage(),
      finishReason: input.finishReason,
      reasoning: runtime.modelReasoning,
      retrieval: runtime.latestToolRetrieval,
      citations: [],
      availableCitations: runtime.citationRegistry.list(),
      retrievalCalls: runtime.collectRetrievalCalls(),
      toolCalls: runtime.collectToolCalls(),
      meteredLlmCalls: [...(runtime.billingScope?.meteredCalls() ?? [])],
      ...(finalRenderBlocks.length > 0
        ? { renderBlocks: finalRenderBlocks }
        : {}),
      thinkingSteps: listThinkingSteps({
        stepsById: runtime.thinkingStepsById,
        stepOrder: runtime.thinkingStepOrder,
      }),
      reasoningSegments: runtime.reasoningSegments,
      agentCheckpoint: {
        beforeInput: input.beforeInputCheckpoint,
        beforeAssistant: parkCheckpoint,
        resume: parkCheckpoint,
        final: parkCheckpoint,
      },
    },
  };
  return { kind: "done" };
}
