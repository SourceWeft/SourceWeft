import type { ThreadExecutionTarget } from "@sourceweft/contracts";
import type { ChatItem } from "./dashboard-chat-types";

/** The thread shape the sidebar needs; every API thread response satisfies it. */
export type ChatThreadLike = {
  id: string;
  title: string;
  sourceCount?: number | null;
  updatedAt?: string | null;
  createdAt?: string | null;
  lastMessageAt?: string | null;
  visibility?: ChatItem["visibility"] | null;
  executionTarget?: ThreadExecutionTarget;
  parentThreadId?: string | null;
  personaId?: string | null;
  origin?: ChatItem["origin"] | null;
  createdBy?: string | null;
  memoryEnabled?: boolean | null;
  children?: ChatThreadLike[] | null;
};

export function normalizeUpdatedAt(value?: string | null) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}

export function mapThreadToChatItem(item: ChatThreadLike): ChatItem {
  return {
    id: item.id,
    executionTarget: item.executionTarget,
    title: item.title,
    // Sort/display timestamp is conversation activity — last message, falling
    // back to creation. NOT updatedAt, which metadata writes (title/model/
    // prefs) bump, which used to make the list reshuffle on every title.
    updatedAt: normalizeUpdatedAt(
      item.lastMessageAt ?? item.createdAt ?? item.updatedAt,
    ),
    sourceCount: item.sourceCount ?? 0,
    // A thread persisted before visibility existed reads as private, matching
    // the column's own default and keeping it out of the shared bucket.
    visibility: item.visibility ?? "private",
    status: "ready",
    parentThreadId: item.parentThreadId ?? null,
    personaId: item.personaId ?? null,
    ...(item.origin ? { origin: item.origin } : {}),
    // Only carried when the response has them, so spreading a refreshed record
    // over a list item never clobbers a known value with a default.
    ...(item.createdBy !== undefined ? { createdBy: item.createdBy } : {}),
    ...(typeof item.memoryEnabled === "boolean"
      ? { memoryEnabled: item.memoryEnabled }
      : {}),
    // The sidebar nests one level, so a child's own children are dropped. The
    // key is only set when the response carried children: a single-thread
    // response has none, and spreading it over a list item must keep the
    // children that item already shows.
    ...(item.children
      ? {
          children: item.children.map((child) =>
            mapThreadToChatItem({ ...child, children: null }),
          ),
        }
      : {}),
  };
}

/** Finds a chat at the top level or nested one level down. */
export function findChatItem(
  items: readonly ChatItem[],
  id: string,
): ChatItem | undefined {
  for (const item of items) {
    if (item.id === id) {
      return item;
    }
    const child = item.children?.find((candidate) => candidate.id === id);
    if (child) {
      return child;
    }
  }
  return undefined;
}

/** Applies `update` to every chat, top level and nested. */
export function mapChatItems(
  items: ChatItem[],
  update: (item: ChatItem) => ChatItem,
): ChatItem[] {
  return items.map((item) => {
    const next = update(item);
    return next.children
      ? { ...next, children: next.children.map(update) }
      : next;
  });
}

/** Removes a chat wherever it sits: a top-level row or a nested child. */
export function removeChatItem(items: ChatItem[], id: string): ChatItem[] {
  return items
    .filter((item) => item.id !== id)
    .map((item) =>
      item.children?.some((child) => child.id === id)
        ? {
            ...item,
            children: item.children.filter((child) => child.id !== id),
          }
        : item,
    );
}

/**
 * The conversations a chat's own delegations opened. The server deletes them
 * together with the chat; a sub-agent conversation a member created under it
 * is kept.
 */
export function delegatedChildChatIds(
  items: readonly ChatItem[],
  id: string,
): string[] {
  const parent = items.find((item) => item.id === id);
  return (parent?.children ?? [])
    .filter((child) => child.origin === "subagent")
    .map((child) => child.id);
}

/**
 * Whether deleting the chats `deletedIds` takes `chatId` away as well: it is
 * one of them, or one of the conversations their delegations opened.
 */
export function chatDeletionRemovesChat(
  items: readonly ChatItem[],
  deletedIds: readonly string[],
  chatId: string,
): boolean {
  if (!chatId) {
    return false;
  }
  return deletedIds.some(
    (id) => id === chatId || delegatedChildChatIds(items, id).includes(chatId),
  );
}

/**
 * Nests `child` under its parent, newest first, replacing an earlier copy.
 * Returns null when the parent is not in `items`, so the caller can decide
 * where an orphan should show instead.
 */
export function insertChildChatItem(
  items: ChatItem[],
  child: ChatItem,
): ChatItem[] | null {
  const parentId = child.parentThreadId;
  if (!parentId) {
    return null;
  }
  let inserted = false;
  const next = items.map((item) => {
    if (item.id !== parentId) {
      return item;
    }
    inserted = true;
    const others = (item.children ?? []).filter(
      (candidate) => candidate.id !== child.id,
    );
    return { ...item, children: [child, ...others] };
  });
  return inserted ? next : null;
}

/** Every chat in display order, parents followed by their children. */
export function flattenChatItems(items: readonly ChatItem[]): ChatItem[] {
  return items.flatMap((item) => [item, ...(item.children ?? [])]);
}

/**
 * Puts a top-level chat into a list in activity order, newest first, replacing
 * any row it already has there. The server orders every chat list this way.
 */
export function insertChatByActivity(
  items: ChatItem[],
  chat: ChatItem,
): ChatItem[] {
  const activity = new Date(chat.updatedAt).getTime();
  const others = items.filter((item) => item.id !== chat.id);
  const index = others.findIndex(
    (item) => new Date(item.updatedAt).getTime() < activity,
  );
  return index === -1
    ? [...others, chat]
    : [...others.slice(0, index), chat, ...others.slice(index)];
}

/**
 * Adds the viewer's pinned chats to a page of the main list (which leaves
 * them out), each in activity order. A pinned chat already on the page keeps
 * one row.
 */
export function mergePinnedChats(
  items: ChatItem[],
  pinned: readonly ChatItem[],
): ChatItem[] {
  return pinned.reduce(
    (merged, chat) => insertChatByActivity(merged, chat),
    items,
  );
}
