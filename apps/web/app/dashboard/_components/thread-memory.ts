import type { ChatItem } from "./dashboard-chat-types";
import { isSharedChat } from "./dashboard-chat-types";
import { isHostOwnedChat } from "./host-owned-chat";

/**
 * Whether the per-chat memory toggle applies to a chat for `currentUserId`.
 *
 * Memory only shapes the creator's own ordinary, private chats, so the toggle
 * is offered only there: never on a teammate's chat, a workspace-visible one,
 * the assistant's host-owned threads, a scheduled run, or a sub-agent
 * conversation. The sidebar menu and the chat header both gate on this, so the
 * two surfaces stay consistent.
 */
export function canToggleThreadMemory(
  item: Pick<
    ChatItem,
    "createdBy" | "visibility" | "origin" | "parentThreadId"
  >,
  currentUserId: string | null | undefined,
): boolean {
  return (
    Boolean(currentUserId) &&
    item.createdBy === currentUserId &&
    !isSharedChat(item) &&
    !isHostOwnedChat(item) &&
    item.origin !== "scheduled" &&
    item.origin !== "subagent" &&
    !item.parentThreadId
  );
}
