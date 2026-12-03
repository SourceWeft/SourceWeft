"use client";

import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { ChatMessageWebPagePart } from "@sourceweft/sdk";

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A page attached to a user message. Its text is untrusted: plain text only. */
export function MessageWebPageCard({
  actions,
  page,
}: {
  actions?: ReactNode;
  page: Omit<ChatMessageWebPagePart, "type">;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const host = hostOf(page.url);
  return (
    <div className="w-full max-w-sm rounded-2xl bg-muted/55 px-3.5 py-2 text-left text-[13px] shadow-[inset_0_0_0_1px_hsl(var(--border)/0.45)]">
      <div className="flex items-center gap-2">
        <a
          className="flex min-w-0 flex-1 items-center gap-2 font-medium text-foreground/80 hover:underline"
          href={page.url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <Globe aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{page.title || host}</span>
        </a>
        {actions}
      </div>
      <details className="mt-1 text-muted-foreground">
        <summary className="cursor-pointer select-none">
          {[
            host,
            t("messageList.webPageCharacters", { count: page.text.length }),
            page.kind === "selection" ? t("messageList.webPageSelection") : "",
            page.truncated ? t("messageList.webPageTruncated") : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </summary>
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans leading-5">
          {page.text}
        </pre>
      </details>
    </div>
  );
}
