"use client";

import { BookmarkPlus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  getPendingWebPages,
  type PendingWebPage,
  removePendingWebPage,
  setPendingWebPages,
  usePendingWebPages,
  webPagesKey as webPagesKeyFor,
} from "../../../../../lib/pending-web-pages";
import type { VersionedMessageGroup } from "./types";
import { getMessageWebPageParts } from "./message-assets";
import { MessageWebPageCard } from "./message-web-page-card";
import { requestSaveSource } from "../../../_components/capture/save-source-dialog";

/** Opens the confirmation; nothing is written until the person agrees there. */
export function saveWebPageAsSource({ text, title, url }: PendingWebPage) {
  requestSaveSource({ kind: "text", text, title, url });
}

/** The `ChatSendInput` fields for what waits in the composer, if anything. */
export function waitingWebPages(webPagesKey: string | undefined) {
  const pages = webPagesKey ? getPendingWebPages(webPagesKey) : [];
  return pages.length ? { webPages: [...pages], webPagesKey } : {};
}

/**
 * The key the composer writes to. Editing a message works on a copy of its
 * pages, so removing one there leaves the conversation's own draft alone.
 */
export function useComposerWebPagesKey({
  editingMessageId,
  isEditing,
  messageGroups,
  webPagesKey,
}: {
  editingMessageId?: string | null;
  isEditing: boolean;
  messageGroups: VersionedMessageGroup[];
  webPagesKey?: string;
}) {
  const editKey =
    isEditing && editingMessageId
      ? webPagesKeyFor({ editingMessageId, workspaceId: "" })
      : undefined;
  // Read once when editing starts: later message updates must not bring a
  // removed page back.
  const groupsRef = useRef(messageGroups);
  groupsRef.current = messageGroups;

  useEffect(() => {
    if (!editKey) return;
    const version = groupsRef.current
      .flatMap((group) => (group.role === "user" ? group.versions : []))
      .find((candidate) => candidate.id === editingMessageId);
    setPendingWebPages(
      editKey,
      version
        ? getMessageWebPageParts(version).map(
            ({ id, kind, text, title, truncated, url }) => ({
              id,
              url,
              title,
              text,
              kind,
              truncated,
            }),
          )
        : [],
    );
    return () => setPendingWebPages(editKey, []);
  }, [editKey, editingMessageId]);

  return editKey ?? webPagesKey;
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
                    aria-label={t("composer.webPageSave")}
                    className="-my-0.5 shrink-0 rounded-md p-1 text-foreground/55 hover:bg-background/60"
                    onClick={() => onSaveAsSource(page)}
                    title={t("composer.webPageSave")}
                    type="button"
                  >
                    <BookmarkPlus aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
                <button
                  aria-label={t("composer.remove", {
                    name: page.title || page.url,
                  })}
                  className="-my-0.5 shrink-0 rounded-md p-1 text-foreground/55 hover:bg-background/60"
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
