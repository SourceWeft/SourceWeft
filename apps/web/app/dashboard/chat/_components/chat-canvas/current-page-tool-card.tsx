"use client";

import { AlertTriangle, Loader2, ScanText } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  CURRENT_PAGE_RESULT_TYPE,
  PAGE_READ_STATUSES,
  READ_CURRENT_PAGE_TOOL_NAME,
  type PageReadStatus,
} from "@sourceweft/contracts/on-screen";
import { toObjectRecord } from "../../../../../lib/records";
import {
  ASSISTANT_ACTIVITY_ICON_CLASS,
  ASSISTANT_ACTIVITY_LABEL_CLASS,
  ASSISTANT_ACTIVITY_ROW_CLASS,
} from "./assistant-activity-layout";
import type { ToolCallRecord } from "./types";

export function isCurrentPageToolCard(toolName: string) {
  return toolName === READ_CURRENT_PAGE_TOOL_NAME;
}

export type CurrentPageCardDisplay =
  | { state: "reading" }
  | { state: "read"; site: string | null }
  // Another member's view: nothing about whether, or what, it read.
  | { state: "redacted" }
  | {
      state: "not_read";
      reason: Exclude<PageReadStatus, "ok"> | "alreadyRead";
    };

const STATUSES: ReadonlySet<string> = new Set(PAGE_READ_STATUSES);

function parseOutput(output: unknown): Record<string, unknown> | null {
  if (typeof output !== "string") return toObjectRecord(output);
  try {
    return toObjectRecord(JSON.parse(output));
  } catch {
    return null;
  }
}

function hostOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** What the row says. Only the site's host is shown, never path or title. */
export function readCurrentPageCardDisplay(
  toolCall: ToolCallRecord,
): CurrentPageCardDisplay {
  const record = parseOutput(toolCall.output);
  if (record?.type === CURRENT_PAGE_RESULT_TYPE) {
    if (record.redacted === true) return { state: "redacted" };
    if (record.alreadyRead === true) {
      return { state: "not_read", reason: "alreadyRead" };
    }
    const status =
      typeof record.status === "string" && STATUSES.has(record.status)
        ? (record.status as PageReadStatus)
        : "failed";
    if (status === "ok") {
      const pages = Array.isArray(record.pages) ? record.pages : [];
      return { state: "read", site: hostOf(toObjectRecord(pages[0])?.url) };
    }
    return { state: "not_read", reason: status };
  }
  if (toolCall.status === "error") {
    return { state: "not_read", reason: "failed" };
  }
  return { state: "reading" };
}

/**
 * Reading the page beside the side panel (#793), in the browser card's row
 * style: "Reading the page beside the panel", "Read producthunt.com",
 * "Not read: you declined".
 */
export function CurrentPageToolCard({
  toolCall,
}: {
  toolCall: ToolCallRecord;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const display = readCurrentPageCardDisplay(toolCall);
  const failed = display.state === "not_read";
  const reading = display.state === "reading";
  const title =
    display.state === "reading"
      ? t("currentPage.row.reading")
      : display.state === "not_read"
        ? t("currentPage.row.notRead", {
            reason: t(`currentPage.reason.${display.reason}`),
          })
        : display.state === "redacted"
          ? t("currentPage.row.redacted")
          : display.site
            ? t("currentPage.row.read", { site: display.site })
            : t("currentPage.row.readPage");

  return (
    <div className="group text-muted-foreground">
      <div className={ASSISTANT_ACTIVITY_ROW_CLASS}>
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          {failed ? (
            <AlertTriangle className="size-3.5 text-muted-foreground/75" />
          ) : reading ? (
            <Loader2 className="size-3.5 animate-spin text-primary motion-reduce:animate-none" />
          ) : (
            <ScanText className="size-3.5 text-muted-foreground/75" />
          )}
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span
            className="min-w-0 truncate text-[13px] text-foreground/80"
            title={title}
          >
            {title}
          </span>
        </span>
      </div>
    </div>
  );
}
