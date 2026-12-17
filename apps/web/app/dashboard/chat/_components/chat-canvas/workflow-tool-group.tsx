import type { ReactNode } from "react";
import { ChevronRight, Layers, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Shimmer } from "@sourceweft/ui-web/components/ai-elements/shimmer";
import { cn } from "@sourceweft/ui-web/lib/utils";
import {
  ASSISTANT_ACTIVITY_ICON_CLASS,
  ASSISTANT_ACTIVITY_LABEL_CLASS,
  ASSISTANT_ACTIVITY_ROW_CLASS,
} from "./assistant-activity-layout";
import type { WorkflowBlockEntry } from "./subagent-grouping";
import { summarizeToolGroup } from "./tool-group-summary";
import {
  getMergedRowTitle,
  getRunningToolLabel,
  isFailedToolCall,
  mergeToolRows,
  summarizeToolTargets,
  type ToolRow,
} from "./tool-rows";
import { ToolTypeIcon } from "./tool-type-icon";
import type { ToolCallRecord } from "./types";
import {
  useActivityDisclosure,
  useHasManuallyExpandedReasoning,
} from "./activity-disclosure-state";

function reasoningIds(entries: WorkflowBlockEntry[]) {
  return entries
    .filter((entry) => entry.block.type === "reasoning")
    .map((entry) => entry.block.id);
}

type ToolCallResolver = (
  entry: WorkflowBlockEntry,
) => ToolCallRecord | undefined;

/** Neighbouring lookups on one row, e.g. "Read Game skill runtime.md ×2". */
function MergedToolRow({
  renderEntry,
  row,
}: {
  renderEntry: (entry: WorkflowBlockEntry) => ReactNode;
  row: Extract<ToolRow, { kind: "merged" }>;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const [isOpen, setOpen] = useActivityDisclosure(
    "tool-row",
    row.entries[0]?.block.id ?? "",
    useHasManuallyExpandedReasoning(reasoningIds(row.entries)),
  );
  const targets = summarizeToolTargets(row.toolCalls, t("toolRow.separator"));

  return (
    <div data-tool-row="true">
      <button
        aria-expanded={isOpen}
        className={cn(
          ASSISTANT_ACTIVITY_ROW_CLASS,
          "text-muted-foreground transition-colors hover:text-foreground",
        )}
        onClick={() => setOpen(!isOpen)}
        type="button"
      >
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          <ToolTypeIcon toolName={row.toolCalls[0]?.tool ?? ""} />
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span className="shrink-0 text-[13px] text-foreground/80">
            {getMergedRowTitle(row.toolCalls, t)}
          </span>
          <span
            className="min-w-0 truncate text-[13px] text-muted-foreground/70"
            title={targets}
          >
            {targets}
          </span>
        </span>
        <span className="grid size-4 shrink-0 place-items-center">
          <ChevronRight
            className={cn(
              "size-3 text-muted-foreground/50 transition-transform",
              isOpen && "rotate-90",
            )}
          />
        </span>
      </button>
      {isOpen ? (
        <div className="ml-[10px] space-y-1 border-border/70 border-l pl-2">
          {row.entries.map((entry) => (
            <div key={entry.block.id}>{renderEntry(entry)}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A run of tool calls shown as one summary row ("Used Gmail, read 3 files,
 * and ran a command"), folded until the user opens it. While the run is live
 * the header names the running call; failures are counted there instead of
 * opening the group.
 */
export function WorkflowToolGroup({
  entries,
  isRunning,
  renderEntry,
  resolveToolCall,
}: {
  entries: WorkflowBlockEntry[];
  isRunning: boolean;
  renderEntry: (entry: WorkflowBlockEntry) => ReactNode;
  resolveToolCall: ToolCallResolver;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const locale = useLocale();

  const toolCalls = entries
    .map(resolveToolCall)
    .filter((toolCall): toolCall is ToolCallRecord => Boolean(toolCall));
  const failedCount = toolCalls.filter(isFailedToolCall).length;
  const runningToolCall = [...toolCalls]
    .reverse()
    .find((toolCall) => toolCall.status === "running");
  const isLive = isRunning || Boolean(runningToolCall);
  // Thinking the user opened before it joined the group stays in view.
  const hasExpandedReasoning = useHasManuallyExpandedReasoning(
    reasoningIds(entries),
  );
  const [isOpen, setOpen] = useActivityDisclosure(
    "tool-group",
    entries[0]?.block.id ?? "",
    hasExpandedReasoning,
  );
  const label = runningToolCall
    ? getRunningToolLabel(runningToolCall, t)
    : summarizeToolGroup({ locale, t, toolCalls });

  return (
    <div data-tool-group="true">
      <button
        aria-expanded={isOpen}
        className={cn(
          ASSISTANT_ACTIVITY_ROW_CLASS,
          "group text-muted-foreground transition-colors hover:text-foreground",
        )}
        onClick={() => setOpen(!isOpen)}
        type="button"
      >
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          {isLive ? (
            <Loader2 className="size-3.5 animate-spin text-primary motion-reduce:animate-none" />
          ) : (
            <Layers className="size-3.5 text-muted-foreground/75" />
          )}
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span
            className="truncate text-[13px] text-foreground/80"
            title={label}
          >
            {runningToolCall ? (
              // Shimmer is an inline block, which would be cut off without an
              // ellipsis unless it truncates itself.
              <Shimmer className="block truncate" duration={1}>
                {label}
              </Shimmer>
            ) : (
              label
            )}
          </span>
          {failedCount > 0 ? (
            <span className="shrink-0 text-destructive text-xs">
              <span aria-hidden="true">· </span>
              {t("toolGroup.failed", { count: failedCount })}
            </span>
          ) : null}
        </span>
        <span className="grid size-4 shrink-0 place-items-center">
          <ChevronRight
            className={cn(
              "size-3 text-muted-foreground/50 transition-transform",
              isOpen && "rotate-90",
            )}
          />
        </span>
      </button>
      {isOpen ? (
        <div className="space-y-1">
          {mergeToolRows(entries, resolveToolCall).map((row) =>
            row.kind === "merged" ? (
              <MergedToolRow
                key={row.key}
                renderEntry={renderEntry}
                row={row}
              />
            ) : (
              <div key={row.entry.block.id}>{renderEntry(row.entry)}</div>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
