"use client";

import { AlertTriangle, Globe, Loader2, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  BROWSER_HANDOFF_TOOL_NAME,
  BROWSER_TOOL_NAMES,
  BROWSER_TOOL_RESULT_TYPE,
} from "@sourceweft/contracts/browser";
import { toObjectRecord } from "../../../../../lib/records";
import {
  ASSISTANT_ACTIVITY_DETAIL_CLASS,
  ASSISTANT_ACTIVITY_ICON_CLASS,
  ASSISTANT_ACTIVITY_LABEL_CLASS,
  ASSISTANT_ACTIVITY_ROW_CLASS,
} from "./assistant-activity-layout";
import type { ToolCallRecord } from "./types";

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

/** The seven browser tools own this card instead of the generic one. */
export function isBrowserToolCard(toolName: string) {
  return BROWSER_TOOL_NAME_SET.has(toolName);
}

type BrowserAction =
  | "tabs"
  | "navigate"
  | "read"
  | "scroll"
  | "wait"
  | "screenshot"
  | "handoff";

export type BrowserCardDisplay =
  | { state: "action"; action: BrowserAction; site: string | null }
  | { state: "awaiting"; action: BrowserAction; site: string | null }
  // The server stripped the call for a non-creator: nothing but the tool name.
  | { state: "redacted" }
  | { state: "error"; code: string }
  | null;

const ACTION_BY_TOOL: Record<string, BrowserAction> = {
  browser_tabs: "tabs",
  browser_navigate: "navigate",
  browser_read: "read",
  browser_scroll: "scroll",
  browser_wait: "wait",
  browser_screenshot: "screenshot",
  browser_handoff: "handoff",
};

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    return toObjectRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

/** The result may arrive wrapped as a serialized ToolMessage; unwrap either form. */
function parseOutput(output: unknown): Record<string, unknown> | null {
  if (typeof output === "string") {
    return parseJsonRecord(output);
  }
  const record = toObjectRecord(output);
  if (!record || record.type === BROWSER_TOOL_RESULT_TYPE) {
    return record;
  }
  const content = toObjectRecord(record.kwargs)?.content ?? record.content;
  return typeof content === "string" ? parseJsonRecord(content) : null;
}

function decodeEntities(text: string) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The host of a `<browser_page url="…">` the creator can see, or null. Only
 * the origin is surfaced in the card — never a path, query or page text. */
function hostFromPageBlock(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /<browser_page url="([^"]*)"/.exec(value);
  if (!match) return null;
  try {
    return new URL(decodeEntities(match[1] ?? "")).hostname || null;
  } catch {
    return null;
  }
}

function hostFromUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).hostname || null;
  } catch {
    return null;
  }
}

function readSite(
  record: Record<string, unknown> | null,
  toolCall: ToolCallRecord,
): string | null {
  if (record) {
    const fromContent =
      hostFromPageBlock(record.content) ?? hostFromPageBlock(record.page);
    if (fromContent) return fromContent;
    if (Array.isArray(record.tabs)) {
      for (const tab of record.tabs) {
        const host = hostFromPageBlock(toObjectRecord(tab)?.page);
        if (host) return host;
      }
    }
  }
  // The navigate destination is the model's own input (not page-derived), so it
  // is a safe fallback while the page is still loading.
  return hostFromUrl(toObjectRecord(toolCall.input)?.url);
}

export function readBrowserCardDisplay(
  toolCall: ToolCallRecord,
): BrowserCardDisplay {
  const action = ACTION_BY_TOOL[toolCall.tool];
  if (!action) return null;
  const record = parseOutput(toolCall.output);
  if (record && record.type === BROWSER_TOOL_RESULT_TYPE) {
    if (record.redacted === true) return { state: "redacted" };
    if (record.ok === false) {
      return {
        state: "error",
        code:
          typeof record.code === "string" ? record.code.toUpperCase() : "ERROR",
      };
    }
    return { state: "action", action, site: readSite(record, toolCall) };
  }
  if (toolCall.status === "error") {
    return { state: "error", code: "ERROR" };
  }
  if (
    toolCall.status === "running" ||
    toolCall.status === "approval_requested"
  ) {
    return { state: "awaiting", action, site: readSite(null, toolCall) };
  }
  return null;
}

function errorDetailKey(code: string): string {
  const map: Record<string, string> = {
    BROWSER_OFFLINE: "offline",
    NOT_ALLOWED: "notAllowed",
    PERMISSION_TIMEOUT: "permissionTimeout",
    SITE_BLOCKED: "siteBlocked",
    STALE_REF: "staleRef",
    RESTRICTED_PAGE: "restrictedPage",
    STOPPED_BY_USER: "stopped",
    HANDOFF_REQUIRED: "handoffRequired",
    TIMEOUT: "timeout",
    CANCELLED: "cancelled",
    RESULT_UNAVAILABLE: "resultUnavailable",
    OUTCOME_UNKNOWN: "outcomeUnknown",
    VISION_UNAVAILABLE: "visionUnavailable",
  };
  return map[code] ?? "generic";
}

export function BrowserToolCard({ toolCall }: { toolCall: ToolCallRecord }) {
  const t = useTranslations("dashboardChatCanvas");
  const display = readBrowserCardDisplay(toolCall);
  if (!display) return null;

  const failed = display.state === "error";
  const awaiting = display.state === "awaiting";
  const isHandoff = toolCall.tool === BROWSER_HANDOFF_TOOL_NAME;

  const title = failed
    ? t("browser.failed")
    : display.state === "redacted"
      ? t("browser.redacted")
      : t(`browser.action.${display.action}`);

  const site = display.state === "action" || awaiting ? display.site : null;

  return (
    <div className="group text-muted-foreground">
      <div className={ASSISTANT_ACTIVITY_ROW_CLASS}>
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          {failed ? (
            <AlertTriangle className="size-3.5 text-destructive" />
          ) : awaiting ? (
            <Loader2 className="size-3.5 animate-spin text-primary motion-reduce:animate-none" />
          ) : isHandoff ? (
            <UserRound className="size-3.5 text-muted-foreground/75" />
          ) : (
            <Globe className="size-3.5 text-muted-foreground/75" />
          )}
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span
            className="shrink-0 text-[13px] text-foreground/80"
            title={title}
          >
            {title}
          </span>
          {site ? (
            <span
              className="min-w-0 truncate text-[13px] text-muted-foreground/70"
              title={site}
            >
              {site}
            </span>
          ) : null}
        </span>
      </div>
      {awaiting && toolCall.status !== "error" ? (
        <div className={ASSISTANT_ACTIVITY_DETAIL_CLASS}>
          <p>{t("browser.awaiting")}</p>
        </div>
      ) : null}
      {failed ? (
        <div className={ASSISTANT_ACTIVITY_DETAIL_CLASS}>
          <p>{t(`browser.error.${errorDetailKey(display.code)}`)}</p>
        </div>
      ) : null}
    </div>
  );
}
