export type ChatVisibility = "private" | "workspace" | "public_link";

export type ChatItem = {
  executionTarget?: import("@sourceweft/contracts").ThreadExecutionTarget;
  id: string;
  title: string;
  updatedAt: string;
  sourceCount: number;
  visibility: ChatVisibility;
  status?: "ready" | "running" | "attention";
  /** The thread this sub-agent conversation nests under; null at top level. */
  parentThreadId?: string | null;
  /**
   * What created the thread: a person, a sub-agent, a scheduled task run, or a
   * workspace assistant's router/ticket worker thread.
   */
  origin?:
    "user" | "subagent" | "scheduled" | "assistant_router" | "assistant_ticket";
  /** The persona driving the thread; null for an ordinary chat. */
  personaId?: string | null;
  /**
   * Who created the thread; null for legacy or system threads. The per-chat
   * memory toggle is offered only to the creator, so the sidebar compares this
   * against the signed-in user.
   */
  createdBy?: string | null;
  /** Whether long-term memory is on for this chat. Labels the per-chat toggle. */
  memoryEnabled?: boolean;
  /** One visible level: the sub-agent conversations nested under this chat. */
  children?: ChatItem[];
};

/** True for a thread that is visible to the whole workspace, not just its author. */
export function isSharedChat(item: Pick<ChatItem, "visibility">) {
  return item.visibility !== "private";
}
