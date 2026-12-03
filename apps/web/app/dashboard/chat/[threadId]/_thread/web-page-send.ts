import type { ChatInputWebPage } from "@sourceweft/sdk";
import {
  CHAT_WEB_PAGE_MAX_COUNT,
  CHAT_WEB_PAGE_MAX_TOTAL_CHARS,
} from "@sourceweft/contracts";
import {
  getPendingWebPages,
  type PendingWebPage,
  removeSentWebPages,
  setPendingWebPages,
} from "../../../../../lib/pending-web-pages";

type CarriedWebPages = {
  webPages?: PendingWebPage[];
  webPagesKey?: string;
};

/** The message went out or was queued: its pages leave the composer. */
export function releaseWebPages({ webPages, webPagesKey }: CarriedWebPages) {
  if (!webPagesKey || !webPages?.length) return;
  removeSentWebPages(
    webPagesKey,
    webPages.map((page) => page.id),
  );
}

/**
 * The message never reached the server: its pages come back ahead of any added
 * since. What no longer fits one message is dropped from the newest end.
 */
export function restoreWebPages({ webPages, webPagesKey }: CarriedWebPages) {
  if (!webPagesKey || !webPages?.length) return;
  const ids = new Set(webPages.map((page) => page.id));
  let total = 0;
  setPendingWebPages(
    webPagesKey,
    [
      ...webPages,
      ...getPendingWebPages(webPagesKey).filter((page) => !ids.has(page.id)),
    ]
      .slice(0, CHAT_WEB_PAGE_MAX_COUNT)
      .filter(
        (page) => (total += page.text.length) <= CHAT_WEB_PAGE_MAX_TOTAL_CHARS,
      ),
  );
}

/** The request's pages: the schema is strict, so the local id stays here. */
export function wireWebPages(
  pages: PendingWebPage[] | undefined,
): ChatInputWebPage[] | undefined {
  return pages?.map(({ kind, text, title, truncated, url }) => ({
    url,
    title,
    text,
    kind,
    truncated,
  }));
}
