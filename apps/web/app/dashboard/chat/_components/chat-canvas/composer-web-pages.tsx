"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  getPendingWebPages,
  type PendingWebPage,
  removePendingWebPage,
  usePendingWebPages,
} from "../../../../../lib/pending-web-pages";
import { MessageWebPageCard } from "./message-web-page-card";

/** The `ChatSendInput` fields for what waits in the composer, if anything. */
export function waitingWebPages(webPagesKey: string | undefined) {
  const pages = webPagesKey ? getPendingWebPages(webPagesKey) : [];
  return pages.length ? { webPages: [...pages], webPagesKey } : {};
}

/** The pages waiting in the composer: preview, remove, or keep as a source. */
export function ComposerWebPageCards({
  onSaveAsSource,
  webPagesKey,
}: {
  onSaveAsSource?: (page: PendingWebPage) => void;
  webPagesKey: string;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const pages = usePendingWebPages(webPagesKey);
  if (pages.length === 0) return null;

  return (
    <ul className="flex max-h-[40svh] w-full flex-col gap-2 overflow-y-auto">
      {pages.map((page) => (
        <li key={page.id}>
          <MessageWebPageCard
            actions={
              <>
                {onSaveAsSource ? (
                  <button
                    className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-background/60"
                    onClick={() => onSaveAsSource(page)}
                    type="button"
                  >
                    {t("composer.webPageSave")}
                  </button>
                ) : null}
                <button
                  aria-label={t("composer.remove", {
                    name: page.title || page.url,
                  })}
                  className="rounded-md p-1 text-foreground/55 hover:bg-background/60"
                  onClick={() => removePendingWebPage(webPagesKey, page.id)}
                  type="button"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </>
            }
            page={page}
          />
        </li>
      ))}
    </ul>
  );
}
