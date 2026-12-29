/**
 * Stream handler for `read_current_page` pauses (#793 PR 2).
 *
 * The tool's body calls `interrupt()` with a {@link CurrentPageInterruptValue}
 * (`type: "current_page"`: what to read and why, no url or title). The runner
 * routes those here; this surfaces a `current_page_request` on the tool output
 * channel and ends the turn with `finishReason: "current_page_requested"`,
 * exactly as `ask-user-stream-handler.ts` does for a question (both use
 * `parkTurnOnUserInterrupt`). The web app answers by uploading what the side
 * panel read and resuming with `toolApprovalResume.currentPage`.
 */

import {
  CURRENT_PAGE_FINISH_REASON,
  READ_CURRENT_PAGE_TOOL_NAME,
  type CurrentPageRequest,
} from "@sourceweft/contracts/on-screen";
import type { AgentCheckpointRef } from "../..";
import type { AgentRunnableConfig } from "./checkpoint";
import type { DeepAgentTurnEvent } from "./events";
import type { TurnRuntime } from "./turn-runtime";
import type { createThreadAgent } from "..";
import {
  isCurrentPageInterruptValue,
  type CurrentPageInterruptValue,
} from "../../../on-screen-context/tool";
import {
  parkTurnOnUserInterrupt,
  type UserInterruptParkResult,
} from "./user-interrupt-park";

type Agent = Awaited<ReturnType<typeof createThreadAgent>>;

type ExtractedCurrentPageInterrupt = {
  value: CurrentPageInterruptValue;
  interruptId?: string;
};

/** Pull page-read interrupts (and their langgraph interrupt ids). */
export function extractCurrentPageInterrupts(
  payload: unknown,
): ExtractedCurrentPageInterrupt[] {
  const interrupts = (payload as { __interrupt__?: unknown })?.__interrupt__;
  if (!Array.isArray(interrupts)) return [];
  return interrupts.flatMap((entry) => {
    const value = (entry as { value?: unknown })?.value;
    if (!isCurrentPageInterruptValue(value)) return [];
    const rawId = (entry as { id?: unknown })?.id;
    const interruptId =
      typeof rawId === "string" && rawId.trim().length > 0
        ? rawId.trim()
        : undefined;
    return [interruptId ? { value, interruptId } : { value }];
  });
}

/** True if any pending interrupt in an `updates` payload is a page read. */
export function payloadHasCurrentPageInterrupt(payload: unknown): boolean {
  return extractCurrentPageInterrupts(payload).length > 0;
}

export async function* handleCurrentPageStreamChunk(input: {
  agent: Agent;
  beforeInputCheckpoint: AgentCheckpointRef | null;
  finalCheckpoint: AgentCheckpointRef | null;
  payload: unknown;
  runConfig: AgentRunnableConfig;
  runtime: TurnRuntime;
  threadId: string;
  userId: string;
  workspaceId: string;
}): AsyncGenerator<DeepAgentTurnEvent, UserInterruptParkResult> {
  const pageReads = extractCurrentPageInterrupts(input.payload);
  if (pageReads.length === 0) return { kind: "continue" };
  return yield* parkTurnOnUserInterrupt({
    ...input,
    boundary: {
      toolCallId: "current_page",
      tool: READ_CURRENT_PAGE_TOOL_NAME,
    },
    finishReason: CURRENT_PAGE_FINISH_REASON,
    logs: {
      paused: "Agent turn paused to read the page beside the side panel",
      noCheckpoint: "read_current_page interrupt had no pending checkpoint",
    },
    waitingCalls: (checkpointId) =>
      pageReads.map(({ value, interruptId }) => {
        const request: CurrentPageRequest = {
          type: "current_page_request",
          schemaVersion: 1,
          // Stable and payload-derived, like a question's id.
          id: `page:${interruptId ?? checkpointId}:${value.toolCallId}`,
          toolCallId: value.toolCallId,
          ...(interruptId ? { interruptId } : {}),
          want: value.want,
          reason: value.reason,
        };
        return {
          toolCallId: value.toolCallId,
          tool: READ_CURRENT_PAGE_TOOL_NAME,
          input: { want: value.want, reason: value.reason },
          output: request,
          logFields: { requestId: request.id, kind: value.want },
        };
      }),
  });
}
