import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * One row per message a person sent, with no content (Issue #828). Usage
 * statistics read it instead of `messages`, so that deleting a chat or a
 * workspace does not rewrite past numbers: there is no foreign key on purpose.
 * Rows go away only when the turn that created the message is rolled back or
 * the sender's account is deleted.
 */
export const chatActivity = pgTable(
  "chat_activity",
  {
    messageId: text("message_id").primaryKey(),
    userId: text("user_id").notNull(),
    threadId: text("thread_id").notNull(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    /** The conversation's origin when the message was sent. */
    threadOrigin: text("thread_origin").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("chat_activity_sent_user_idx").on(table.sentAt, table.userId),
    index("chat_activity_user_sent_idx").on(table.userId, table.sentAt),
    index("chat_activity_thread_sent_idx").on(table.threadId, table.sentAt),
  ],
);
