import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { emptyJsonObject } from "./shared";

/**
 * Deployment-level administration of registered users (Issue #783). Neither
 * table has a foreign key to the Better Auth tables: those are migrated
 * separately, and the event history must outlive the account it is about.
 */

/** A user is suspended exactly while a row exists here. */
export const userSuspensions = pgTable("user_suspensions", {
  userId: text("user_id").primaryKey(),
  reason: text("reason").notNull(),
  suspendedBy: text("suspended_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

/**
 * What platform admins did to a user. `action` is a code-side name (for example
 * `user.suspend`); the table does not constrain it.
 */
export const platformAdminEvents = pgTable(
  "platform_admin_events",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    targetUserId: text("target_user_id").notNull(),
    action: text("action").notNull(),
    reason: text("reason"),
    details: jsonb("details")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("platform_admin_events_target_idx").on(
      table.targetUserId,
      table.createdAt,
    ),
  ],
);
