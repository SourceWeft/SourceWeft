import { desc, sql } from "drizzle-orm";
import { pendingInputStatusSchema } from "@sourceweft/contracts/pending-input";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { emptyJsonObject, sqlEnumList } from "./shared";
import { threads } from "./threads";
import { workspaces } from "./identity-workspace";

type PendingInputStatus = (typeof pendingInputStatusSchema.options)[number];

/**
 * A chat message sent while its thread already has a run in progress, held
 * here until it either joins that run (status `steered`) or starts its own
 * (status `started`). `runKey` is the queueing request's idempotency key.
 */
export const threadPendingInputs = pgTable(
  "thread_pending_inputs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id").notNull(),
    runKey: text("run_key").notNull(),
    requestJson: jsonb("request_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    status: text("status")
      .$type<PendingInputStatus>()
      .notNull()
      .default("pending"),
    holdCode: text("hold_code"),
    steeredRunId: text("steered_run_id"),
    steeredAt: timestamp("steered_at", { withTimezone: true, mode: "date" }),
    confirmedAt: timestamp("confirmed_at", {
      withTimezone: true,
      mode: "date",
    }),
    startedRunId: text("started_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "thread_pending_inputs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_pending_inputs_thread_workspace_team_fk",
      columns: [table.threadId, table.workspaceId, table.teamId],
      foreignColumns: [threads.id, threads.workspaceId, threads.teamId],
    }).onDelete("cascade"),
    check(
      "thread_pending_inputs_status_check",
      sql`${table.status} in (${sqlEnumList(pendingInputStatusSchema.options)})`,
    ),
    check(
      "thread_pending_inputs_steered_run_check",
      sql`${table.status} <> 'steered' or ${table.steeredRunId} is not null`,
    ),
    check(
      "thread_pending_inputs_started_run_check",
      sql`${table.status} <> 'started' or ${table.startedRunId} is not null`,
    ),
    unique("thread_pending_inputs_run_key_uq").on(
      table.teamId,
      table.workspaceId,
      table.runKey,
    ),
    index("thread_pending_inputs_thread_status_created_idx").on(
      table.teamId,
      table.workspaceId,
      table.threadId,
      table.status,
      desc(table.createdAt),
    ),
    index("thread_pending_inputs_steered_run_idx")
      .on(table.steeredRunId)
      .where(sql`${table.steeredRunId} is not null`),
  ],
);

export type ThreadPendingInputRow = typeof threadPendingInputs.$inferSelect;
