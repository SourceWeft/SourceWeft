import type {
  BrowserAction,
  BrowserErrorCode,
} from "@sourceweft/contracts/browser";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { threads } from "./threads";

/** A one-time code that a signed-in user created for their extension to claim. */
export const browserPairings = pgTable("browser_pairings", {
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id").notNull(),
  challenge: text("challenge").notNull(),
  name: text("name").notNull(),
  expiresAt: timestamp("expires_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
});

export const browserDevices = pgTable(
  "browser_devices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    connectionId: text("connection_id"),
    heartbeatAt: timestamp("heartbeat_at", {
      withTimezone: true,
      mode: "date",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("browser_devices_token_uq").on(table.tokenHash)],
);

/**
 * One action sent to a browser. There is deliberately no result column: page
 * content and screenshots are never stored, and `args` is cleared when the call
 * settles.
 */
export const browserInvocations = pgTable(
  "browser_invocations",
  {
    id: text("id").primaryKey(),
    deviceId: text("device_id")
      .notNull()
      .references(() => browserDevices.id),
    userId: text("user_id").notNull(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    action: text("action").$type<BrowserAction>().notNull(),
    args: jsonb("args").$type<Record<string, unknown>>(),
    /**
     * Canonical SHA-256 of the dispatched `args`. Set once at insert and never
     * cleared, so a resent call id can be checked for a parameter conflict even
     * after `args` has been nulled on settlement.
     */
    argsHash: text("args_hash").notNull(),
    status: text("status")
      .$type<
        | "pending"
        | "accepted"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "outcome_unknown"
      >()
      .notNull()
      .default("pending"),
    errorCode: text("error_code").$type<BrowserErrorCode>(),
    /** Written through `redactUrlQuery`: no query string or fragment. */
    urlRedacted: text("url_redacted"),
    deadline: timestamp("deadline", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "browser_invocations_status_check",
      sql`${table.status} in ('pending', 'accepted', 'succeeded', 'failed', 'cancelled', 'outcome_unknown')`,
    ),
    index("browser_invocations_device_status_idx").on(
      table.deviceId,
      table.status,
    ),
    index("browser_invocations_thread_idx").on(table.threadId),
  ],
);

/** The browser the creator of a chat chose for it. */
export const threadBrowserBindings = pgTable("thread_browser_bindings", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  deviceId: text("device_id")
    .notNull()
    .references(() => browserDevices.id),
  userId: text("user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
});
