import { chatActivity, db } from "@sourceweft/db";
import { eq, sql } from "drizzle-orm";

/**
 * The record of messages people sent (Issue #828). It holds no content and no
 * foreign keys, so deleting a chat or a workspace leaves it in place.
 */

type Executor = Pick<typeof db, "insert" | "delete">;

export async function recordChatActivity(
  executor: Executor,
  row: typeof chatActivity.$inferInsert,
): Promise<void> {
  await executor.insert(chatActivity).values(row).onConflictDoNothing();
}

/** For a message that is being taken back: its turn never happened. */
export async function deleteChatActivityForMessage(
  executor: Executor,
  messageId: string,
): Promise<void> {
  await executor
    .delete(chatActivity)
    .where(eq(chatActivity.messageId, messageId));
}

/** For account deletion: nothing keyed to the user outlives the account. */
export async function deleteUserChatActivity(userId: string): Promise<void> {
  await db.delete(chatActivity).where(eq(chatActivity.userId, userId));
}

/**
 * Records the messages that exist but have no record, such as those sent while
 * a deployment was still running the previous version. Safe to repeat. Only
 * conversations a person started, like the migration that created the table:
 * elsewhere a stored message does not say whether a person sent it.
 *
 * Returns how many records were added.
 */
export async function backfillChatActivity(): Promise<number> {
  const result = await db.execute(sql`
    insert into chat_activity
      (message_id, user_id, thread_id, team_id, workspace_id, thread_origin, sent_at)
    select m.id, m.created_by, m.thread_id, m.team_id, m.workspace_id, t.origin, m.created_at
    from messages m
    join threads t on t.id = m.thread_id
    where m.role = 'user' and m.created_by is not null and t.origin = 'user'
    on conflict (message_id) do nothing
  `);
  return result.rowCount ?? 0;
}
