import { TOOL_STOPPED_BY_USER_ERROR } from "@sourceweft/contracts";
import { resolveToolCallArtifactId } from "./artifact-work-state";
import type { MessageVersion, ToolCallRecord } from "./types";

export function isStoppedToolCall(toolCall: Pick<ToolCallRecord, "error">) {
  return toolCall.error === TOOL_STOPPED_BY_USER_ERROR;
}

/**
 * A stopped or failed run has nothing left in progress, whatever its saved or
 * streamed records still say. Calls that already handed work to an artifact
 * keep their status: the artifact reports its own progress.
 */
export function settleEndedRunVersion(
  version: MessageVersion,
  outcome: "cancelled" | "failed",
): MessageVersion {
  const error =
    outcome === "cancelled" ? TOOL_STOPPED_BY_USER_ERROR : undefined;
  const settleTool = <
    T extends {
      status: string;
      output?: unknown;
      error?: string | null;
    },
  >(
    tool: T,
  ): T =>
    tool.status === "running" && !resolveToolCallArtifactId(tool.output)
      ? { ...tool, status: "error", error: tool.error ?? error }
      : tool;

  return {
    ...version,
    toolCalls: version.toolCalls?.map(settleTool),
    traceParts: version.traceParts?.map((part) => {
      if (part.kind === "tool") {
        return settleTool(part);
      }
      return part.kind === "step" && part.status === "in_progress"
        ? { ...part, status: "completed" as const }
        : part;
    }),
    thinkingSteps: version.thinkingSteps?.map((step) =>
      step.status === "in_progress"
        ? { ...step, status: "completed" as const }
        : step,
    ),
  };
}
