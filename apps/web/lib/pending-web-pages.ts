"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  CHAT_WEB_PAGE_MAX_COUNT,
  CHAT_WEB_PAGE_MAX_TOTAL_CHARS,
  type ChatInputWebPage,
} from "@sourceweft/contracts";

/**
 * Web pages waiting to be sent with a message. Kept outside the composer, which
 * remounts on every send, queued replay and title change, and per conversation
 * so a page never follows the person into another one.
 */
export type PendingWebPage = ChatInputWebPage & { id: string };

const STORAGE_PREFIX = "sourceweft.pending-web-pages.v1:";
const OWNER_KEY = "sourceweft.pending-web-pages.owner";
const EMPTY: readonly PendingWebPage[] = [];

const cache = new Map<string, readonly PendingWebPage[]>();
const listeners = new Set<() => void>();

export function webPagesKey({
  editingMessageId,
  threadId,
  workspaceId,
}: {
  editingMessageId?: string | null;
  threadId?: string | null;
  workspaceId: string;
}): string {
  if (editingMessageId) return `edit:${editingMessageId}`;
  return threadId ? `thread:${threadId}` : `new:${workspaceId}`;
}

function isPendingWebPage(value: unknown): value is PendingWebPage {
  const page = value as Partial<PendingWebPage> | null;
  return (
    typeof page?.id === "string" &&
    typeof page.url === "string" &&
    typeof page.title === "string" &&
    typeof page.text === "string" &&
    (page.kind === "page" || page.kind === "selection") &&
    typeof page.truncated === "boolean"
  );
}

function readStored(key: string): readonly PendingWebPage[] {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(STORAGE_PREFIX + key) ?? "[]",
    );
    return Array.isArray(value) && value.every(isPendingWebPage) && value.length
      ? value
      : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function getPendingWebPages(key: string): readonly PendingWebPage[] {
  let pages = cache.get(key);
  if (!pages) {
    pages = readStored(key);
    cache.set(key, pages);
  }
  return pages;
}

export function setPendingWebPages(
  key: string,
  pages: readonly PendingWebPage[],
): void {
  cache.set(key, pages.length ? pages : EMPTY);
  try {
    if (pages.length) {
      sessionStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(pages));
    } else {
      sessionStorage.removeItem(STORAGE_PREFIX + key);
    }
  } catch {
    // Without storage the pages live only as long as this document.
  }
  for (const listener of listeners) listener();
}

/** Cuts to `length` without leaving the first half of a surrogate pair. */
function cutText(text: string, length: number) {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

export function addPendingWebPage(
  key: string,
  page: ChatInputWebPage,
): { ok: true; page: PendingWebPage } | { ok: false } {
  const pages = getPendingWebPages(key);
  const room =
    CHAT_WEB_PAGE_MAX_TOTAL_CHARS -
    pages.reduce((total, each) => total + each.text.length, 0);
  if (pages.length >= CHAT_WEB_PAGE_MAX_COUNT || room <= 0) {
    return { ok: false };
  }
  const fits = page.text.length <= room;
  const text = fits ? page.text : cutText(page.text, room);
  if (!text) return { ok: false };
  const added = {
    ...page,
    id: crypto.randomUUID(),
    text,
    truncated: page.truncated || !fits,
  };
  setPendingWebPages(key, [...pages, added]);
  return { ok: true, page: added };
}

export function removeSentWebPages(key: string, ids: readonly string[]): void {
  setPendingWebPages(
    key,
    getPendingWebPages(key).filter((page) => !ids.includes(page.id)),
  );
}

export function removePendingWebPage(key: string, id: string): void {
  removeSentWebPages(key, [id]);
}

/**
 * Waiting pages belong to the account that attached them. A different account
 * in the same tab starts with none: it may share the workspace, not the pages.
 */
export function claimPendingWebPages(userId: string): void {
  try {
    if (sessionStorage.getItem(OWNER_KEY) === userId) return;
    const stored: string[] = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(STORAGE_PREFIX)) stored.push(key);
    }
    for (const key of stored) sessionStorage.removeItem(key);
    sessionStorage.setItem(OWNER_KEY, userId);
  } catch {
    // Without storage nothing outlives the document anyway.
  }
  cache.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function usePendingWebPages(
  key: string | undefined,
): readonly PendingWebPage[] {
  const snapshot = useCallback(
    () => (key ? getPendingWebPages(key) : EMPTY),
    [key],
  );
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}
