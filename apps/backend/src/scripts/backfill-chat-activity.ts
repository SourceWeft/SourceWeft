import "dotenv/config";
import { closeDatabase } from "@sourceweft/db";
import { backfillChatActivity } from "../modules/chat-activity";

/**
 * Run once after every api and worker instance runs a version that records
 * chat activity: it picks up the messages sent in between. Safe to repeat.
 *
 *   pnpm --filter @sourceweft/backend backfill:chat-activity
 */
try {
  const added = await backfillChatActivity();
  console.log(`chat activity records added: ${added}`);
} finally {
  await closeDatabase();
}
