import { desc, sql } from "drizzle-orm";
import { messageRoleSchema } from "@sourceweft/contracts/messages";
import { threadRunStatusSchema } from "@sourceweft/contracts/stream";
import { threadOriginSchema } from "@sourceweft/contracts/threads";
import {
  compactToolCallOperations,
  expandToolCallOperations,
} from "@sourceweft/contracts/thread-message-compaction";
import { workingFilePurposeSchema } from "@sourceweft/contracts/working-files";
import {
  type AnyPgColumn,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { emptyJsonObject, sqlEnumList } from "./shared";
import { workspaces } from "./identity-workspace";

/**
 * jsonb for records holding a run's `toolCalls` (run snapshots, message
 * metadata). Every sandbox tool output carries the message's operation
 * timeline as of that call, so a run with N commands would store O(N²)
 * operations: each distinct operation is written once and restored on read,
 * so callers always see the shape they wrote. Rows stored inline read as-is.
 */
const toolCallRecordJsonb = customType<{
  data: Record<string, unknown>;
  driverData: unknown;
}>({
  dataType() {
    return "jsonb";
  },
  toDriver(value) {
    return JSON.stringify(compactToolCallOperations(value));
  },
  fromDriver(value) {
    const parsed: unknown =
      typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? expandToolCallOperations(parsed as Record<string, unknown>)
      : (parsed as Record<string, unknown>);
  },
});

type ThreadModelSettings = {
  llmProfileAlias?: string | null;
  imageProfileAlias?: string | null;
  visionProfileAlias?: string | null;
  llmModelAlias?: string | null;
  imageModelAlias?: string | null;
  visionModelAlias?: string | null;
};
type MessageRole = (typeof messageRoleSchema.options)[number];
type ThreadVisibility = "private" | "workspace" | "public_link";
type ThreadOrigin = (typeof threadOriginSchema.options)[number];
/**
 * Domain enums live in @sourceweft/contracts so the wire schema, the column
 * type, and the CHECK constraint below cannot drift apart. The dependency only
 * goes db -> contracts; contracts must never import db, or the web bundle would
 * pull in drizzle/pg.
 */
type WorkingFilePurpose = (typeof workingFilePurposeSchema.options)[number];
type ChatThreadRunStatus = (typeof threadRunStatusSchema.options)[number];
type ChatThreadRunMode = "send" | "refresh" | "edit" | "resume";

export const threads = pgTable(
  "threads",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    sourceSelectionJson: jsonb("source_selection_json")
      .$type<import("@sourceweft/contracts").ThreadSourceSelection>()
      .notNull()
      .default(sql`'{"revision":0,"selectedSourceIds":[]}'::jsonb`),
    executionTargetJson: jsonb("execution_target_json")
      .$type<
        | { kind: "cloud" }
        | {
            kind: "local";
            deviceId: string;
            folderId?: string;
            directoryGrantId?: string;
          }
      >()
      .notNull()
      .default(sql`'{"kind":"cloud"}'::jsonb`),
    modelSettingsJson: jsonb("model_settings_json")
      .$type<ThreadModelSettings>()
      .notNull()
      .default(emptyJsonObject),
    chatPreferencesJson: jsonb("chat_preferences_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    visibility: text("visibility")
      .$type<ThreadVisibility>()
      .notNull()
      .default("private"),
    // A sub-agent conversation nests under the thread that spawned or hosts
    // it. Mirrors `messages.parentMessageId`: one level, `set null` on delete
    // so removing the parent keeps the child transcript.
    parentThreadId: text("parent_thread_id").references(
      (): AnyPgColumn => threads.id,
      { onDelete: "set null" },
    ),
    // The persona driving this thread (built-in slug today, table id later).
    personaId: text("persona_id"),
    origin: text("origin").$type<ThreadOrigin>().notNull().default("user"),
    archived: boolean("archived").notNull().default(false),
    memoryEnabled: boolean("memory_enabled").notNull().default(true),
    // Automatic memory extraction ignores messages from before this moment.
    // Turning a memory switch on again moves it forward, so what was said
    // while memory was off is never read afterwards.
    memoryExtractAfter: timestamp("memory_extract_after", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by"),
    // Set when a browser action first returned page content into this chat.
    browserUsedAt: timestamp("browser_used_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastMessageAt: timestamp("last_message_at", {
      withTimezone: true,
      mode: "date",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "threads_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    unique("threads_id_workspace_team_uq").on(
      table.id,
      table.workspaceId,
      table.teamId,
    ),
    check(
      "threads_visibility_check",
      sql`${table.visibility} in ('private', 'workspace', 'public_link')`,
    ),
    check(
      "threads_chat_preferences_object_check",
      sql`jsonb_typeof(${table.chatPreferencesJson}) = 'object'`,
    ),
    check(
      "threads_origin_check",
      sql`${table.origin} in (${sqlEnumList(threadOriginSchema.options)})`,
    ),
    index("threads_workspace_parent_idx").on(
      table.workspaceId,
      table.parentThreadId,
    ),
    index("threads_team_workspace_created_idx").on(
      table.teamId,
      table.workspaceId,
      desc(table.createdAt),
    ),
    index("threads_workspace_last_message_idx").on(
      table.workspaceId,
      desc(table.lastMessageAt),
    ),
    // The automatic memory extraction sweep: idle, top-level, private user
    // threads with memory on, oldest idle first. Keep the sweep's WHERE clause
    // in step with this predicate.
    index("threads_memory_sweep_idx")
      .on(table.lastMessageAt)
      .where(
        sql`${table.origin} = 'user' and ${table.parentThreadId} is null and ${table.visibility} = 'private' and ${table.memoryEnabled} = true`,
      ),
  ],
);

/**
 * A member's own pinned chats. Pins are personal: one row per (chat, member),
 * removed with the chat. Reads always re-apply chat visibility, so a pin on a
 * chat the member can no longer see is simply not listed.
 */
export const threadPins = pgTable(
  "thread_pins",
  {
    threadId: text("thread_id").notNull(),
    userId: text("user_id").notNull(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "thread_pins_pk",
      columns: [table.threadId, table.userId],
    }),
    foreignKey({
      name: "thread_pins_thread_fk",
      columns: [table.threadId, table.workspaceId, table.teamId],
      foreignColumns: [threads.id, threads.workspaceId, threads.teamId],
    }).onDelete("cascade"),
    index("thread_pins_user_workspace_idx").on(
      table.userId,
      table.workspaceId,
      desc(table.pinnedAt),
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    parentMessageId: text("parent_message_id").references(
      (): AnyPgColumn => messages.id,
      {
        onDelete: "set null",
      },
    ),
    role: text("role").$type<MessageRole>().notNull(),
    content: text("content").notNull(),
    contentJson: jsonb("content_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    createdBy: text("created_by"),
    model: text("model"),
    modelAlias: text("model_alias"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    totalTokens: integer("total_tokens"),
    providerCostUsd: numeric("provider_cost_usd", { precision: 18, scale: 12 }),
    latencyMs: integer("latency_ms"),
    creditsConsumed: integer("credits_consumed"),
    metadata: toolCallRecordJsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "messages_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "messages_thread_workspace_team_fk",
      columns: [table.threadId, table.workspaceId, table.teamId],
      foreignColumns: [threads.id, threads.workspaceId, threads.teamId],
    }).onDelete("cascade"),
    check(
      "messages_role_check",
      sql`${table.role} in (${sqlEnumList(messageRoleSchema.options)})`,
    ),
    check(
      "messages_input_tokens_check",
      sql`${table.inputTokens} is null or ${table.inputTokens} >= 0`,
    ),
    check(
      "messages_output_tokens_check",
      sql`${table.outputTokens} is null or ${table.outputTokens} >= 0`,
    ),
    check(
      "messages_total_tokens_check",
      sql`${table.totalTokens} is null or ${table.totalTokens} >= 0`,
    ),
    check(
      "messages_provider_cost_check",
      sql`${table.providerCostUsd} is null or ${table.providerCostUsd} >= 0`,
    ),
    check(
      "messages_latency_ms_check",
      sql`${table.latencyMs} is null or ${table.latencyMs} >= 0`,
    ),
    check(
      "messages_credits_consumed_check",
      sql`${table.creditsConsumed} is null or ${table.creditsConsumed} >= 0`,
    ),
    index("messages_thread_created_idx").on(table.threadId, table.createdAt),
    index("messages_scope_thread_created_id_idx").on(
      table.teamId,
      table.workspaceId,
      table.threadId,
      desc(table.createdAt),
      desc(table.id),
    ),
    index("messages_thread_role_created_idx").on(
      table.threadId,
      table.role,
      table.createdAt,
    ),
    index("messages_parent_message_idx").on(table.parentMessageId),
    index("messages_team_workspace_created_idx").on(
      table.teamId,
      table.workspaceId,
      desc(table.createdAt),
    ),
  ],
);

export const chatThreadRuns = pgTable(
  "chat_thread_runs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    userMessageId: text("user_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    assistantMessageId: text("assistant_message_id").references(
      () => messages.id,
      { onDelete: "set null" },
    ),
    idempotencyKey: text("idempotency_key").notNull(),
    mode: text("mode").$type<ChatThreadRunMode>().notNull(),
    jobId: text("job_id"),
    streamKey: text("stream_key").notNull(),
    status: text("status")
      .$type<ChatThreadRunStatus>()
      .notNull()
      .default("queued"),
    eventOffset: integer("event_offset").notNull().default(0),
    requestJson: jsonb("request_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    snapshotJson: toolCallRecordJsonb("snapshot_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    heartbeatAt: timestamp("heartbeat_at", {
      withTimezone: true,
      mode: "date",
    }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    // How many credits this run cost, for a ticket's worker run to roll up
    // against its credit cap. Null until the run settles; no default.
    consumedCredits: numeric("consumed_credits"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "chat_thread_runs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "chat_thread_runs_thread_workspace_team_fk",
      columns: [table.threadId, table.workspaceId, table.teamId],
      foreignColumns: [threads.id, threads.workspaceId, threads.teamId],
    }).onDelete("cascade"),
    check(
      "chat_thread_runs_status_check",
      sql`${table.status} in (${sqlEnumList(threadRunStatusSchema.options)})`,
    ),
    check(
      "chat_thread_runs_mode_check",
      sql`${table.mode} in ('send', 'refresh', 'edit', 'resume')`,
    ),
    check(
      "chat_thread_runs_event_offset_check",
      sql`${table.eventOffset} >= 0`,
    ),
    check(
      "chat_thread_runs_consumed_credits_check",
      sql`${table.consumedCredits} is null or ${table.consumedCredits} >= 0`,
    ),
    uniqueIndex("chat_thread_runs_idempotency_uq").on(
      table.teamId,
      table.workspaceId,
      table.idempotencyKey,
    ),
    uniqueIndex("chat_thread_runs_thread_active_uq")
      .on(table.teamId, table.workspaceId, table.threadId)
      .where(
        sql`${table.status} in ('queued', 'running', 'cancel_requested', 'waiting_for_approval')`,
      ),
    index("chat_thread_runs_thread_status_created_idx").on(
      table.teamId,
      table.workspaceId,
      table.threadId,
      table.status,
      desc(table.createdAt),
    ),
    index("chat_thread_runs_job_idx").on(table.jobId),
  ],
);

export const workingFiles = pgTable(
  "working_files",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    contentText: text("content_text").notNull().default(""),
    payloadKind: text("payload_kind")
      .$type<"inline_text" | "object">()
      .notNull()
      .default("inline_text"),
    storageBucket: text("storage_bucket"),
    storageKey: text("storage_key"),
    contentHash: text("content_hash")
      .notNull()
      .default(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ),
    origin: text("origin")
      .$type<"user_provided" | "agent_created" | "external" | "unknown">()
      .notNull()
      .default("unknown"),
    mimeType: text("mime_type").notNull().default("text/plain"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    purpose: text("purpose").$type<WorkingFilePurpose>(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "working_files_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "working_files_thread_workspace_team_fk",
      columns: [table.threadId, table.workspaceId, table.teamId],
      foreignColumns: [threads.id, threads.workspaceId, threads.teamId],
    }).onDelete("cascade"),
    uniqueIndex("working_files_thread_path_uq").on(
      table.teamId,
      table.workspaceId,
      table.threadId,
      table.path,
    ),
    check(
      "working_files_path_check",
      sql`${table.path} ~ '^/files/[^[:cntrl:]]+$' and ${table.path} not like '%..%' and ${table.path} not like '%~%' and ${table.path} not like '%//%'`,
    ),
    check(
      "working_files_purpose_check",
      sql`${table.purpose} is null or ${table.purpose} in (${sqlEnumList(workingFilePurposeSchema.options)})`,
    ),
    check("working_files_size_bytes_check", sql`${table.sizeBytes} >= 0`),
    check(
      "working_files_payload_check",
      sql`(${table.payloadKind} = 'inline_text' and ${table.storageBucket} is null and ${table.storageKey} is null) or (${table.payloadKind} = 'object' and ${table.storageBucket} is not null and ${table.storageKey} is not null and ${table.contentText} = '')`,
    ),
    check(
      "working_files_hash_check",
      sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "working_files_origin_check",
      sql`${table.origin} in ('user_provided', 'agent_created', 'external', 'unknown')`,
    ),
    index("working_files_thread_updated_idx").on(
      table.teamId,
      table.workspaceId,
      table.threadId,
      desc(table.updatedAt),
    ),
  ],
);
