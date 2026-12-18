/**
 * Stream handler for proactive `askUser` questions.
 *
 * When the askUser tool calls `interrupt()`, the turn's `updates` stream carries
 * an `__interrupt__` whose value is an {@link AskUserInterruptValue} (discriminated
 * by `type:"ask_user"`, NOT the approval-shaped `{actionRequests,reviewConfigs}`).
 * The runner routes those here instead of to the approval handler.
 *
 * This surfaces the question on the existing tool-confirmation SSE channel (a
 * sibling `agentQuestionRequestSchema` forwarded verbatim by the event mapper),
 * then ends the turn with `finishReason:"user_question_requested"` bound to the
 * interrupt checkpoint. The answer resumes via the same replay route as
 * approvals — see `commandResumeFromToolApprovalResume`'s `askUser` branch.
 */

import type { AgentQuestionRequest } from "@sourceweft/contracts";
import type { AgentCheckpointRef } from "../..";
import type { AgentRunnableConfig } from "./checkpoint";
import type { DeepAgentTurnEvent } from "./events";
import type { TurnRuntime } from "./turn-runtime";
import {
  parkTurnOnUserInterrupt,
  type UserInterruptParkResult,
} from "./user-interrupt-park";
import type { createThreadAgent } from "..";
import {
  isAskUserInterruptValue,
  type AskUserInterruptValue,
} from "../middleware/ask-user";

type Agent = Awaited<ReturnType<typeof createThreadAgent>>;

// Single source of truth with the web gates that must treat a parked question
// as non-terminal; re-exported so existing importers keep their import path.
import { USER_QUESTION_FINISH_REASON } from "@sourceweft/contracts";
export { USER_QUESTION_FINISH_REASON };

export type AskUserStreamHandlerResult = UserInterruptParkResult;

type ExtractedAskUserInterrupt = {
  value: AskUserInterruptValue;
  interruptId?: string;
};

/** Pull ask_user interrupts (and their langgraph interrupt ids) from a payload. */
export function extractAskUserInterrupts(
  payload: unknown,
): ExtractedAskUserInterrupt[] {
  const interrupts = (payload as { __interrupt__?: unknown })?.__interrupt__;
  if (!Array.isArray(interrupts)) {
    return [];
  }
  const result: ExtractedAskUserInterrupt[] = [];
  for (const entry of interrupts) {
    const value = (entry as { value?: unknown })?.value;
    if (!isAskUserInterruptValue(value)) {
      continue;
    }
    const rawId = (entry as { id?: unknown })?.id;
    const interruptId =
      typeof rawId === "string" && rawId.trim().length > 0
        ? rawId.trim()
        : undefined;
    result.push(interruptId ? { value, interruptId } : { value });
  }
  return result;
}

/**
 * Stable, payload-derived id for a question request. Mirrors the HITL approach
 * (bind by interrupt/checkpoint identity, never by a transient tool-call id) so
 * a question raised inside a sub-agent subgraph could still be correlated.
 */
function askUserRequestId(input: {
  checkpointId: string;
  toolCallId: string;
  interruptId?: string;
}): string {
  return `askq:${input.interruptId ?? input.checkpointId}:${input.toolCallId}`;
}

export async function* handleAskUserStreamChunk(input: {
  agent: Agent;
  beforeInputCheckpoint: AgentCheckpointRef | null;
  finalCheckpoint: AgentCheckpointRef | null;
  payload: unknown;
  runConfig: AgentRunnableConfig;
  runtime: TurnRuntime;
  threadId: string;
  userId: string;
  workspaceId: string;
}): AsyncGenerator<DeepAgentTurnEvent, AskUserStreamHandlerResult> {
  const askUserInterrupts = extractAskUserInterrupts(input.payload);
  if (askUserInterrupts.length === 0) {
    return { kind: "continue" };
  }
  return yield* parkTurnOnUserInterrupt({
    ...input,
    boundary: { toolCallId: "user_question", tool: "user_question" },
    finishReason: USER_QUESTION_FINISH_REASON,
    logs: {
      paused: "Agent turn paused for askUser question",
      // No checkpoint to bind the answer to: the pre-fix failure mode was
      // silently stranding the turn.
      noCheckpoint: "askUser interrupt had no pending checkpoint to bind",
    },
    waitingCalls: (checkpointId) =>
      askUserInterrupts.map(({ value, interruptId }) => {
        const toolCallId = value.toolCallId || "user_question";
        const requestId = askUserRequestId({
          checkpointId,
          toolCallId,
          interruptId,
        });
        const request: AgentQuestionRequest = {
          type: "user_question_request",
          schemaVersion: 1,
          id: requestId,
          toolCallId,
          ...(interruptId ? { interruptId } : {}),
          questions: value.questions,
        };
        return {
          toolCallId,
          tool: "askUser",
          input: { questions: value.questions } as Record<string, unknown>,
          output: request,
          logFields: { questionId: requestId },
        };
      }),
  });
}
