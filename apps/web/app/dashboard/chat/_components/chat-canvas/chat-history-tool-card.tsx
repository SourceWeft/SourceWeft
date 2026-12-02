"use client";

import Link from "next/link";
import { AlertTriangle, History } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  CHAT_READ_TOOL_NAME,
  CHAT_SEARCH_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import { CHAT_HISTORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/chat-history";
import { toObjectRecord } from "../../../../../lib/records";
import { formatShortRelativeTime } from "../../../../../lib/relative-time";
import {
  ASSISTANT_ACTIVITY_DETAIL_CLASS,
  ASSISTANT_ACTIVITY_ICON_CLASS,
  ASSISTANT_ACTIVITY_LABEL_CLASS,
  ASSISTANT_ACTIVITY_ROW_CLASS,
} from "./assistant-activity-layout";
import type { ToolCallRecord } from "./types";

/** `chat_search` and `chat_read` own this card instead of the generic one. */
export function isChatHistoryToolCard(toolName: string) {
  return toolName === CHAT_SEARCH_TOOL_NAME || toolName === CHAT_READ_TOOL_NAME;
}

export type ChatHistoryHitDisplay = {
  threadId: string;
  title: string;
  lastMessageAt: string | null;
  snippet: string;
  matchedTerms: number;
};

export type ChatHistoryCardDisplay =
  | {
      state: "search";
      query: string;
      hits: ChatHistoryHitDisplay[];
    }
  | {
      state: "read";
      threadId: string;
      title: string;
      messageCount: number;
      truncated: boolean;
      hasMore: boolean;
    }
  // The server stripped the call for a non-owner: nothing but the tool name.
  | { state: "redacted" }
  | { state: "error"; code: string }
  | null;

// Ids are interpolated into an in-app link, so accept only a plain id shape.
const SAFE_THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function chatHistoryHref(threadId: string) {
  return `/dashboard/chat/${threadId}`;
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    return toObjectRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

/**
 * The result may arrive wrapped: the server stores and streams a serialized
 * LangChain ToolMessage (`kwargs.content`), which the thread normalizer
 * reduces to `{ content }`. Either way `content` holds the JSON string.
 */
function parseOutput(output: unknown): Record<string, unknown> | null {
  if (typeof output === "string") {
    return parseJsonRecord(output);
  }
  const record = toObjectRecord(output);
  if (!record || record.type === CHAT_HISTORY_TOOL_RESULT_TYPE) {
    return record;
  }
  const content = toObjectRecord(record.kwargs)?.content ?? record.content;
  return typeof content === "string" ? parseJsonRecord(content) : null;
}

/**
 * The server escapes titles and snippets with `escapeTagText` (& < >) for the
 * model's benefit. Undo exactly those three entities for display, `&amp;`
 * last so a literal "&lt;" the user typed is not collapsed. Plain text only:
 * React escapes the result again.
 */
export function decodeEscapedTagText(text: string) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function readHit(value: unknown): ChatHistoryHitDisplay | null {
  const hit = toObjectRecord(value);
  if (!hit || typeof hit.threadId !== "string") {
    return null;
  }
  if (!SAFE_THREAD_ID.test(hit.threadId)) {
    return null;
  }
  return {
    threadId: hit.threadId,
    title: typeof hit.title === "string" ? decodeEscapedTagText(hit.title) : "",
    lastMessageAt:
      typeof hit.lastMessageAt === "string" ? hit.lastMessageAt : null,
    snippet:
      typeof hit.snippet === "string" ? decodeEscapedTagText(hit.snippet) : "",
    matchedTerms:
      typeof hit.matchedTerms === "number" && Number.isFinite(hit.matchedTerms)
        ? hit.matchedTerms
        : 0,
  };
}

export function readChatHistoryCardDisplay(
  toolCall: ToolCallRecord,
): ChatHistoryCardDisplay {
  const record = parseOutput(toolCall.output);
  if (!record || record.type !== CHAT_HISTORY_TOOL_RESULT_TYPE) {
    return toolCall.status === "error"
      ? { state: "error", code: "ERROR" }
      : null;
  }
  if (record.redacted === true) {
    return { state: "redacted" };
  }
  if (record.ok !== true) {
    return {
      state: "error",
      code:
        typeof record.code === "string" ? record.code.toUpperCase() : "ERROR",
    };
  }
  if (record.kind === "search") {
    const hits = Array.isArray(record.results)
      ? record.results.flatMap((item) => readHit(item) ?? [])
      : [];
    return {
      state: "search",
      query: typeof record.query === "string" ? record.query : "",
      hits,
    };
  }
  if (record.kind === "read") {
    if (
      typeof record.threadId !== "string" ||
      !SAFE_THREAD_ID.test(record.threadId)
    ) {
      return { state: "error", code: "ERROR" };
    }
    const messages = Array.isArray(record.messages) ? record.messages : [];
    return {
      state: "read",
      threadId: record.threadId,
      title:
        typeof record.title === "string"
          ? decodeEscapedTagText(record.title)
          : "",
      messageCount: messages.length,
      truncated: messages.some(
        (message) => toObjectRecord(message)?.truncated === true,
      ),
      hasMore:
        typeof record.nextCursor === "string" && record.nextCursor.length > 0,
    };
  }
  return null;
}

export function ChatHistoryToolCard({
  toolCall,
}: {
  toolCall: ToolCallRecord;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const locale = useLocale();
  const display = readChatHistoryCardDisplay(toolCall);
  const isRead = toolCall.tool === CHAT_READ_TOOL_NAME;

  if (!display) {
    return null;
  }

  const failed = display.state === "error";
  const title = failed
    ? isRead
      ? t("chatHistory.failedRead")
      : t("chatHistory.failed")
    : isRead
      ? t("chatHistory.read")
      : t("chatHistory.searched");
  const errorDetail =
    display.state === "error"
      ? display.code === "NOT_FOUND"
        ? t("chatHistory.notFound")
        : display.code === "INVALID_CURSOR"
          ? t("chatHistory.invalidCursor")
          : null
      : null;
  const openLabel = (name: string) =>
    t("chatHistory.openChat", { title: name || t("chatHistory.untitled") });

  return (
    <div className="group text-muted-foreground">
      <div className={ASSISTANT_ACTIVITY_ROW_CLASS}>
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          {failed ? (
            <AlertTriangle className="size-3.5 text-destructive" />
          ) : (
            <History className="size-3.5 text-muted-foreground/75" />
          )}
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span
            className="shrink-0 text-[13px] text-foreground/80"
            title={title}
          >
            {title}
          </span>
          {display.state === "search" && display.query ? (
            <span
              className="min-w-0 truncate text-[13px] text-muted-foreground/70"
              title={display.query}
            >
              {t("chatHistory.query", { query: display.query })}
            </span>
          ) : null}
        </span>
      </div>
      {errorDetail ? (
        <div className={ASSISTANT_ACTIVITY_DETAIL_CLASS}>
          <p>{errorDetail}</p>
        </div>
      ) : null}
      {display.state === "search" ? (
        <div className={ASSISTANT_ACTIVITY_DETAIL_CLASS}>
          {display.hits.length === 0 ? (
            <p>{t("chatHistory.noResults")}</p>
          ) : (
            <ul className="space-y-1.5">
              {display.hits.map((hit) => (
                <li className="min-w-0" key={hit.threadId}>
                  <div className="flex min-w-0 items-baseline gap-2">
                    <Link
                      aria-label={openLabel(hit.title)}
                      className="min-w-0 truncate text-foreground/80 underline-offset-2 hover:underline"
                      href={chatHistoryHref(hit.threadId)}
                    >
                      {hit.title || t("chatHistory.untitled")}
                    </Link>
                    {hit.lastMessageAt ? (
                      <span className="shrink-0 text-muted-foreground/60 text-xs">
                        {formatShortRelativeTime(hit.lastMessageAt, locale)}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-muted-foreground/60 text-xs">
                      {t("chatHistory.matched", { count: hit.matchedTerms })}
                    </span>
                  </div>
                  {hit.snippet ? (
                    <p className="line-clamp-2 break-words text-muted-foreground/70 text-xs">
                      {hit.snippet}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {display.state === "read" ? (
        <div className={ASSISTANT_ACTIVITY_DETAIL_CLASS}>
          <Link
            aria-label={openLabel(display.title)}
            className="block truncate text-foreground/80 underline-offset-2 hover:underline"
            href={chatHistoryHref(display.threadId)}
          >
            {display.title || t("chatHistory.untitled")}
          </Link>
          <p className="text-muted-foreground/60 text-xs">
            {[
              t("chatHistory.messages", { count: display.messageCount }),
              display.truncated ? t("chatHistory.shortened") : null,
              display.hasMore ? t("chatHistory.hasMore") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
