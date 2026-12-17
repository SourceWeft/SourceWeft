import type { useTranslations } from "next-intl";
import { hasAgentToolCapability } from "@sourceweft/agent-tool-registry";
import { getRecordValue } from "../../../../../lib/records";
import {
  getAssistantToolTitle,
  getSkillInstructionSource,
  isRedactedSkillInstructionRead,
} from "./assistant-tool-display";
import { resolveReadFilePath } from "./read-file-preview";
import { getToolCallQuery } from "./reasoning-trace-state";
import { isSandboxToolResultFailure } from "./sandbox-tool-result-display";
import { isStoppedToolCall } from "./settle-ended-run";
import type { WorkflowBlockEntry } from "./subagent-grouping";
import type { ToolCallRecord } from "./types";

type Translate = ReturnType<typeof useTranslations>;

/** One line inside an open tool group: a single block, or calls sharing a row. */
export type ToolRow =
  | { entry: WorkflowBlockEntry; kind: "entry" }
  | {
      /** The calls, plus any reasoning between them, in their original order. */
      entries: WorkflowBlockEntry[];
      key: string;
      kind: "merged";
      toolCalls: ToolCallRecord[];
    };

export function isFailedToolCall(toolCall: ToolCallRecord) {
  if (isStoppedToolCall(toolCall)) {
    return false;
  }
  return (
    toolCall.status === "error" ||
    isSandboxToolResultFailure({
      output: toolCall.output,
      toolName: toolCall.tool,
    })
  );
}

function getStringInput(toolCall: ToolCallRecord, key: string) {
  const value = getRecordValue(toolCall.input, key);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The first line of a command, marked when there is more below it. */
export function getCommandLine(command: string) {
  const lines = command
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines[0];
  return first ? (lines.length > 1 ? `${first} …` : first) : null;
}

/**
 * Calls that share a key may share a row. Only lookups have one: a command or
 * an edit is worth reading on its own, so it never merges.
 */
function getMergeKey(toolCall: ToolCallRecord) {
  const { tool } = toolCall;
  if (tool === "read_file") {
    return isRedactedSkillInstructionRead(toolCall)
      ? `skill:${getSkillInstructionSource(toolCall)?.slug ?? ""}`
      : tool;
  }
  if (
    tool === "ls" ||
    tool === "glob" ||
    tool === "grep" ||
    hasAgentToolCapability(tool, "web_query")
  ) {
    return tool;
  }
  return null;
}

/** What a call acted on: a file, a pattern, a search query, or a command. */
export function getToolTarget(toolCall: ToolCallRecord) {
  switch (toolCall.tool) {
    case "read_file":
      return isRedactedSkillInstructionRead(toolCall)
        ? (getSkillInstructionSource(toolCall)?.file ?? null)
        : resolveReadFilePath(toolCall.input);
    case "ls":
      return (
        resolveReadFilePath(toolCall.input) ??
        getStringInput(toolCall, "skillPath")
      );
    case "glob":
    case "grep":
      return getStringInput(toolCall, "pattern");
    case "execute":
      return getCommandLine(getStringInput(toolCall, "command") ?? "");
    default:
      return getToolCallQuery(toolCall);
  }
}

/**
 * Put neighbouring successful lookups of the same kind on one row. Reasoning
 * between two of them moves into the row; anything else, including a failed or
 * running call, ends it.
 */
export function mergeToolRows(
  entries: WorkflowBlockEntry[],
  resolveToolCall: (entry: WorkflowBlockEntry) => ToolCallRecord | undefined,
): ToolRow[] {
  const rows: ToolRow[] = [];
  let run: {
    entries: WorkflowBlockEntry[];
    key: string;
    toolCalls: ToolCallRecord[];
  } | null = null;
  let reasoning: WorkflowBlockEntry[] = [];

  const emit = (list: WorkflowBlockEntry[]) => {
    for (const entry of list) rows.push({ entry, kind: "entry" });
  };
  const flush = () => {
    if (run && run.toolCalls.length > 1) {
      rows.push({
        entries: run.entries,
        key: `tool-row:${run.entries[0]?.block.id ?? ""}`,
        kind: "merged",
        toolCalls: run.toolCalls,
      });
    } else if (run) {
      emit(run.entries);
    }
    emit(reasoning);
    run = null;
    reasoning = [];
  };

  for (const entry of entries) {
    if (entry.block.type === "reasoning") {
      reasoning.push(entry);
      continue;
    }
    const toolCall = resolveToolCall(entry);
    const key =
      toolCall?.status === "completed" && !isFailedToolCall(toolCall)
        ? getMergeKey(toolCall)
        : null;
    if (toolCall && run && key === run.key) {
      run.entries.push(...reasoning, entry);
      run.toolCalls.push(toolCall);
      reasoning = [];
      continue;
    }
    flush();
    if (toolCall && key !== null) {
      run = { entries: [entry], key, toolCalls: [toolCall] };
    } else {
      emit([entry]);
    }
  }
  flush();
  return rows;
}

/** Shortest path endings, from the file name up, that tell the paths apart. */
function shortenPaths(paths: string[]) {
  const ending = (path: string, depth: number) =>
    path.split("/").filter(Boolean).slice(-depth).join("/") || path;
  return new Map(
    paths.map((path) => {
      const segments = path.split("/").filter(Boolean).length;
      let depth = 1;
      while (
        depth < segments &&
        paths.some(
          (other) =>
            other !== path && ending(other, depth) === ending(path, depth),
        )
      ) {
        depth += 1;
      }
      return [path, ending(path, depth)] as const;
    }),
  );
}

/** "main.js ×3, track.js": each target once, counted when it repeats. */
export function summarizeToolTargets(
  toolCalls: ToolCallRecord[],
  separator: string,
) {
  const counts = new Map<string, number>();
  for (const toolCall of toolCalls) {
    const target = getToolTarget(toolCall);
    if (target) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  if (counts.size === 0) {
    return `×${toolCalls.length}`;
  }
  const isFileRow = toolCalls[0]?.tool === "read_file";
  const names = isFileRow ? shortenPaths([...counts.keys()]) : null;
  return [...counts]
    .map(([target, count]) => {
      const name = names?.get(target) ?? target;
      return count > 1 ? `${name} ×${count}` : name;
    })
    .join(separator);
}

export function getMergedRowTitle(toolCalls: ToolCallRecord[], t: Translate) {
  const first = toolCalls[0];
  if (!first) return "";
  if (isRedactedSkillInstructionRead(first)) {
    const skill = getSkillInstructionSource(first)?.name;
    return skill
      ? t("toolRow.readSkill", { skill })
      : t("toolCard.skill.loadInstructionsGeneric");
  }
  return first.tool === "read_file"
    ? t("toolRow.readFiles")
    : getAssistantToolTitle(first, t);
}

/** The running call in the group header: what it does and what it acts on. */
export function getRunningToolLabel(toolCall: ToolCallRecord, t: Translate) {
  const title = getAssistantToolTitle(toolCall, t);
  // A skill read already names its file in the title.
  const target = isRedactedSkillInstructionRead(toolCall)
    ? null
    : getToolTarget(toolCall);
  return target ? `${title} · ${target}` : title;
}
