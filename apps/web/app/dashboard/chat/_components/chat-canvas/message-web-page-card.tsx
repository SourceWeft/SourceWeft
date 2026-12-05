"use client";

import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import type { ChatMessageWebPagePart } from "@sourceweft/sdk";
import { cn } from "@sourceweft/ui-web/lib/utils";

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * A page attached to a user message: one row, opened to read what it holds.
 * Its text is untrusted: plain text only.
 */
export function MessageWebPageCard({
  actions,
  page,
}: {
  actions?: ReactNode;
  page: Omit<ChatMessageWebPagePart, "type">;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const [open, setOpen] = useState(false);
  const previewId = useId();
  const host = hostOf(page.url);
  return (
    <div
      className={cn(
        "max-w-full rounded-2xl bg-muted/55 px-3.5 py-2 text-left text-[13px] shadow-[inset_0_0_0_1px_hsl(var(--border)/0.45)] sm:max-w-sm",
        open ? "w-full" : "w-fit",
      )}
    >
      <div className="flex items-center gap-1">
        <button
          aria-controls={open ? previewId : undefined}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          <Globe
            aria-hidden="true"
            className="size-4 shrink-0 text-foreground/75"
          />
          <span className="truncate font-medium text-foreground/80">
            {page.title || host}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {[
              page.kind === "selection"
                ? t("messageList.webPageSelection")
                : "",
              t("messageList.webPageCharacters", { count: page.text.length }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </button>
        {actions}
      </div>
      {open ? (
        <div className="mt-1.5 text-muted-foreground" id={previewId}>
          <div className="flex items-center gap-1.5 text-xs">
            <a
              className="min-w-0 truncate underline underline-offset-2 hover:text-foreground"
              href={page.url}
              rel="noopener noreferrer"
              target="_blank"
            >
              {host}
            </a>
            {page.truncated ? (
              <span className="shrink-0">
                · {t("messageList.webPageTruncated")}
              </span>
            ) : null}
          </div>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans leading-5">
            {page.text}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
