import { desc, sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  scheduleOccurrenceStatusSchema,
  scheduleSkipReasonSchema,
  scheduleTriggerKindSchema,
  type ScheduleOccurrenceStatus,
  type ScheduleSkipReason,
  type ScheduleTriggerKind,
} from "@sourceweft/contracts/scheduled-tasks";
import { emptyJsonObject, sqlEnumList } from "./shared";
import { workspaces } from "./identity-workspace";
import { agentTasks } from "./agent-tasks";
import { chatThreadRuns, threads } from "./threads";

type ConnectorStatus = "active" | "paused" | "error" | "disabled";
type ConnectorOAuthAccountStatus =
  "active" | "reauth_required" | "revoked" | "disabled";
type SyncRunTriggerType = "manual" | "scheduled" | "webhook" | "backfill";
type SyncRunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled"
  | "skipped"
  | "blocked";
type ConnectorSyncBlock = {
  reason: "PAGES_LIMIT_EXCEEDED" | "CONNECTOR_BILLING_OWNER_UNAVAILABLE";
  runId: string;
  blockedAt: string;
  indexedCount: number;
  requestedPages: number | null;
  availablePages: number | null;
  resumeCheckedAt?: string | null;
};
type ConnectorActionRiskLevel = "low" | "medium" | "high";
type ConnectorActionRunStatus =
  | "proposed"
  | "approved"
  | "rejected"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";
type ConnectorWebhookEventStatus =
  "received" | "queued" | "processed" | "ignored" | "failed";
type AgentToolTrustRuleStatus = "active" | "revoked";
type McpTransport = "streamable_http" | "http_sse_compat" | "sse" | "stdio";
type McpAuthType =
  "none" | "bearer" | "api_key_header" | "custom_headers" | "oauth";
type McpRiskLevel = "read" | "write" | "destructive" | "unknown";
type WorkspaceMcpInstallStatus = "active" | "disabled" | "error";
type WorkspaceMcpCredentialStatus =
  "not_required" | "required" | "configured" | "invalid";
type McpInstallSource = "market" | "custom" | "local_import";
type McpActionRunStatus =
  | "proposed"
  | "approved"
  | "rejected"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";

export const connectorOAuthAccounts = pgTable(
  "connector_oauth_accounts",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorType: text("connector_type").notNull(),
    providerAccountId: text("provider_account_id"),
    providerAccountEmail: text("provider_account_email"),
    displayName: text("display_name").notNull(),
    scopes: jsonb("scopes")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    accessTokenEncrypted: text("access_token_encrypted").notNull(),
    refreshTokenEncrypted: text("refresh_token_encrypted"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    status: text("status")
      .$type<ConnectorOAuthAccountStatus>()
      .notNull()
      .default("active"),
    lastRefreshAt: timestamp("last_refresh_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastError: text("last_error"),
    // Personal Data Reporting: when the stored name/email were last read from
    // the provider, and when the account was last reported to it.
    profileRetrievedAt: timestamp("profile_retrieved_at", {
      withTimezone: true,
      mode: "date",
    }),
    personalDataReportedAt: timestamp("personal_data_reported_at", {
      withTimezone: true,
      mode: "date",
    }),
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
      name: "connector_oauth_accounts_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    unique("connector_oauth_accounts_id_workspace_team_uq").on(
      table.id,
      table.workspaceId,
      table.teamId,
    ),
    check(
      "connector_oauth_accounts_status_check",
      sql`${table.status} in ('active', 'reauth_required', 'revoked', 'disabled')`,
    ),
    check(
      "connector_oauth_accounts_scopes_array_check",
      sql`jsonb_typeof(${table.scopes}) = 'array'`,
    ),
    index("connector_oauth_accounts_workspace_type_status_idx").on(
      table.workspaceId,
      table.connectorType,
      table.status,
    ),
    index("connector_oauth_accounts_team_workspace_created_idx").on(
      table.teamId,
      table.workspaceId,
      desc(table.createdAt),
    ),
  ],
);

export const connectorOAuthStates = pgTable(
  "connector_oauth_states",
  {
    id: text("id").primaryKey(),
    stateHash: text("state_hash").notNull(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    connectorType: text("connector_type").notNull(),
    redirectAfter: text("redirect_after"),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
    attemptRef: text("attempt_ref"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "connector_oauth_states_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    uniqueIndex("connector_oauth_states_state_hash_uq").on(table.stateHash),
    index("connector_oauth_states_workspace_user_created_idx").on(
      table.workspaceId,
      table.userId,
      desc(table.createdAt),
    ),
    index("connector_oauth_states_expires_idx").on(table.expiresAt),
  ],
);

export const sourceConnectors = pgTable(
  "source_connectors",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorType: text("connector_type").notNull(),
    name: text("name").notNull(),
    configJson: jsonb("config_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    secretRef: text("secret_ref"),
    oauthAccountId: text("oauth_account_id").references(
      () => connectorOAuthAccounts.id,
      { onDelete: "restrict" },
    ),
    status: text("status").$type<ConnectorStatus>().notNull().default("active"),
    periodicIndexingEnabled: boolean("periodic_indexing_enabled")
      .notNull()
      .default(false),
    indexingFrequencyMinutes: integer("indexing_frequency_minutes"),
    lastIndexedAt: timestamp("last_indexed_at", {
      withTimezone: true,
      mode: "date",
    }),
    nextScheduledAt: timestamp("next_scheduled_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastError: text("last_error"),
    // Platform-imposed pause (quota, no billable owner). Deliberately outside
    // configJson: the sync cursor's scope hash covers configJson.
    syncBlock: jsonb("sync_block").$type<ConnectorSyncBlock>(),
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
      name: "source_connectors_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "source_connectors_oauth_account_workspace_team_fk",
      columns: [table.oauthAccountId, table.workspaceId, table.teamId],
      foreignColumns: [
        connectorOAuthAccounts.id,
        connectorOAuthAccounts.workspaceId,
        connectorOAuthAccounts.teamId,
      ],
    }).onDelete("restrict"),
    unique("source_connectors_id_workspace_team_uq").on(
      table.id,
      table.workspaceId,
      table.teamId,
    ),
    check(
      "source_connectors_status_check",
      sql`${table.status} in ('active', 'paused', 'error', 'disabled')`,
    ),
    check(
      "source_connectors_indexing_frequency_check",
      sql`${table.indexingFrequencyMinutes} is null or ${table.indexingFrequencyMinutes} > 0`,
    ),
    uniqueIndex("source_connectors_workspace_type_name_uq").on(
      table.workspaceId,
      table.connectorType,
      table.name,
    ),
    uniqueIndex("source_connectors_oauth_account_uq")
      .on(table.oauthAccountId)
      .where(sql`${table.oauthAccountId} is not null`),
    index("source_connectors_team_workspace_status_next_idx").on(
      table.teamId,
      table.workspaceId,
      table.status,
      table.nextScheduledAt,
    ),
    index("source_connectors_workspace_created_idx").on(
      table.workspaceId,
      desc(table.createdAt),
    ),
  ],
);

export const connectorActionRuns = pgTable(
  "connector_action_runs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorId: text("connector_id")
      .notNull()
      .references(() => sourceConnectors.id, { onDelete: "cascade" }),
    connectorType: text("connector_type").notNull(),
    actionType: text("action_type").notNull(),
    agentToolName: text("agent_tool_name"),
    riskLevel: text("risk_level").$type<ConnectorActionRiskLevel>().notNull(),
    status: text("status").$type<ConnectorActionRunStatus>().notNull(),
    requestJson: jsonb("request_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    requestPreview: text("request_preview").notNull(),
    resultJson: jsonb("result_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    externalId: text("external_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    approvedBy: text("approved_by"),
    executedBy: text("executed_by"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "connector_action_runs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "connector_action_runs_connector_workspace_team_fk",
      columns: [table.connectorId, table.workspaceId, table.teamId],
      foreignColumns: [
        sourceConnectors.id,
        sourceConnectors.workspaceId,
        sourceConnectors.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "connector_action_runs_risk_level_check",
      sql`${table.riskLevel} in ('low', 'medium', 'high')`,
    ),
    check(
      "connector_action_runs_status_check",
      sql`${table.status} in ('proposed', 'approved', 'rejected', 'running', 'succeeded', 'failed', 'canceled')`,
    ),
    index("connector_action_runs_connector_created_idx").on(
      table.connectorId,
      desc(table.createdAt),
    ),
    index("connector_action_runs_workspace_status_created_idx").on(
      table.workspaceId,
      table.status,
      desc(table.createdAt),
    ),
    uniqueIndex("connector_action_runs_idempotency_uq").on(
      table.workspaceId,
      table.connectorId,
      table.idempotencyKey,
    ),
  ],
);

export const connectorSyncRuns = pgTable(
  "connector_sync_runs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorId: text("connector_id")
      .notNull()
      .references(() => sourceConnectors.id, { onDelete: "cascade" }),
    triggerType: text("trigger_type").$type<SyncRunTriggerType>().notNull(),
    status: text("status").$type<SyncRunStatus>().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    heartbeatAt: timestamp("heartbeat_at", {
      withTimezone: true,
      mode: "date",
    }),
    discoveredCount: integer("discovered_count").notNull().default(0),
    indexedCount: integer("indexed_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "connector_sync_runs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "connector_sync_runs_connector_workspace_team_fk",
      columns: [table.connectorId, table.workspaceId, table.teamId],
      foreignColumns: [
        sourceConnectors.id,
        sourceConnectors.workspaceId,
        sourceConnectors.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "connector_sync_runs_trigger_type_check",
      sql`${table.triggerType} in ('manual', 'scheduled', 'webhook', 'backfill')`,
    ),
    check(
      "connector_sync_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'succeeded', 'failed', 'canceled', 'skipped', 'blocked')`,
    ),
    check(
      "connector_sync_runs_discovered_count_check",
      sql`${table.discoveredCount} >= 0`,
    ),
    check(
      "connector_sync_runs_indexed_count_check",
      sql`${table.indexedCount} >= 0`,
    ),
    check(
      "connector_sync_runs_failed_count_check",
      sql`${table.failedCount} >= 0`,
    ),
    index("connector_sync_runs_connector_created_idx").on(
      table.connectorId,
      desc(table.createdAt),
    ),
    index("connector_sync_runs_workspace_status_created_idx").on(
      table.workspaceId,
      table.status,
      desc(table.createdAt),
    ),
  ],
);

/**
 * Durable time rules. A row targets one thing: a connector (`connector_sync`,
 * workspace-owned) or a scheduled task (`agent_task`, owned by the user it
 * runs as). The composite foreign key keeps a task's schedule in the task's
 * own workspace, team and owner.
 */
export const taskSchedules = pgTable(
  "task_schedules",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    taskKind: text("task_kind")
      .$type<"connector_sync" | "agent_task">()
      .notNull(),
    ownerKind: text("owner_kind")
      .$type<"workspace" | "user">()
      .notNull()
      .default("workspace"),
    ownerUserId: text("owner_user_id"),
    connectorId: text("connector_id").references(() => sourceConnectors.id, {
      onDelete: "cascade",
    }),
    agentTaskId: text("agent_task_id"),
    enabled: boolean("enabled").notNull().default(false),
    intervalMinutes: integer("interval_minutes"),
    specVersion: integer("spec_version").notNull().default(1),
    specJson: jsonb("spec_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    timezone: text("timezone").notNull().default("UTC"),
    nextDueAt: timestamp("next_due_at", { withTimezone: true, mode: "date" }),
    retryAt: timestamp("retry_at", { withTimezone: true, mode: "date" }),
    lastAttemptAt: timestamp("last_attempt_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastSuccessAt: timestamp("last_success_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastErrorCode: text("last_error_code"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "task_schedules_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_schedules_connector_workspace_team_fk",
      columns: [table.connectorId, table.workspaceId, table.teamId],
      foreignColumns: [
        sourceConnectors.id,
        sourceConnectors.workspaceId,
        sourceConnectors.teamId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_schedules_agent_task_owner_fk",
      columns: [
        table.agentTaskId,
        table.workspaceId,
        table.teamId,
        table.ownerUserId,
      ],
      foreignColumns: [
        agentTasks.id,
        agentTasks.workspaceId,
        agentTasks.teamId,
        agentTasks.ownerUserId,
      ],
    }).onDelete("cascade"),
    check(
      "task_schedules_kind_check",
      sql`${table.taskKind} in ('connector_sync', 'agent_task')`,
    ),
    check(
      "task_schedules_target_check",
      sql`(${table.taskKind} = 'connector_sync' and ${table.ownerKind} = 'workspace' and ${table.connectorId} is not null and ${table.agentTaskId} is null and ${table.intervalMinutes} > 0) or (${table.taskKind} = 'agent_task' and ${table.ownerKind} = 'user' and ${table.ownerUserId} is not null and ${table.agentTaskId} is not null and ${table.connectorId} is null)`,
    ),
    uniqueIndex("task_schedules_connector_uq").on(table.connectorId),
    uniqueIndex("task_schedules_agent_task_uq").on(table.agentTaskId),
    index("task_schedules_due_idx").on(table.enabled, table.nextDueAt),
  ],
);

/**
 * One durable occurrence per schedule slot, independent of BullMQ state.
 *
 * `team_id`/`workspace_id` repeat the schedule's so a run history can be read
 * with a tenant filter and no join. `sync_run_id` links a connector run;
 * `chat_run_id`/`thread_id` link the chat run and conversation a scheduled
 * task produced. `last_error` is for developers; what a person is shown comes
 * from `skip_reason`.
 */
export const scheduleOccurrences = pgTable(
  "schedule_occurrences",
  {
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .notNull()
      .references(() => taskSchedules.id, { onDelete: "cascade" }),
    // The schedule's own team and workspace, repeated so a run history can
    // be read with a tenant filter. Every writer sets them.
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    // The slot's nominal time; a task's fixed offset is not part of it.
    scheduledFor: timestamp("scheduled_for", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    status: text("status")
      .$type<ScheduleOccurrenceStatus>()
      .notNull()
      .default("pending"),
    triggerKind: text("trigger_kind")
      .$type<ScheduleTriggerKind>()
      .notNull()
      .default("schedule"),
    skipReason: text("skip_reason").$type<ScheduleSkipReason>(),
    syncRunId: text("sync_run_id").references(() => connectorSyncRuns.id, {
      onDelete: "set null",
    }),
    chatRunId: text("chat_run_id").references(() => chatThreadRuns.id, {
      onDelete: "set null",
    }),
    threadId: text("thread_id").references(() => threads.id, {
      onDelete: "set null",
    }),
    // The task version that ran, to trace a result back to its prompt.
    taskVersion: integer("task_version"),
    // True when the run made up for a slot missed while the platform was down.
    isCatchUp: boolean("is_catch_up").notNull().default(false),
    retryAt: timestamp("retry_at", { withTimezone: true, mode: "date" }),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "schedule_occurrences_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    uniqueIndex("schedule_occurrences_slot_uq").on(
      table.scheduleId,
      table.scheduledFor,
    ),
    index("schedule_occurrences_pending_idx").on(table.status, table.retryAt),
    check("schedule_occurrences_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "schedule_occurrences_status_check",
      sql`${table.status} in (${sqlEnumList(scheduleOccurrenceStatusSchema.options)})`,
    ),
    check(
      "schedule_occurrences_trigger_kind_check",
      sql`${table.triggerKind} in (${sqlEnumList(scheduleTriggerKindSchema.options)})`,
    ),
    check(
      "schedule_occurrences_skip_reason_check",
      sql`${table.skipReason} is null or (${table.status} in ('skipped', 'blocked') and ${table.skipReason} in (${sqlEnumList(scheduleSkipReasonSchema.options)}))`,
    ),
    check(
      "schedule_occurrences_task_version_check",
      sql`${table.taskVersion} is null or ${table.taskVersion} >= 1`,
    ),
  ],
);

/** Provider-owned progress, kept separate from schedule timing and public config. */
export const connectorSyncState = pgTable("connector_sync_state", {
  connectorId: text("connector_id")
    .primaryKey()
    .references(() => sourceConnectors.id, { onDelete: "cascade" }),
  scopeHash: text("scope_hash").notNull(),
  generation: integer("generation").notNull().default(0),
  committedCursorJson: jsonb("committed_cursor_json").$type<Record<
    string,
    unknown
  > | null>(),
  pageCursorJson: jsonb("page_cursor_json").$type<Record<
    string,
    unknown
  > | null>(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

export const agentToolTrustRules = pgTable(
  "agent_tool_trust_rules",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    domain: text("domain").notNull(),
    toolName: text("tool_name").notNull(),
    connectorId: text("connector_id").references(() => sourceConnectors.id, {
      onDelete: "cascade",
    }),
    targetType: text("target_type"),
    targetId: text("target_id"),
    allowedRiskLevels: jsonb("allowed_risk_levels")
      .$type<ConnectorActionRiskLevel[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text("status").$type<AgentToolTrustRuleStatus>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    createdFromConfirmationId: text("created_from_confirmation_id"),
    lastUsedAt: timestamp("last_used_at", {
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
      name: "agent_tool_trust_rules_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_tool_trust_rules_connector_workspace_team_fk",
      columns: [table.connectorId, table.workspaceId, table.teamId],
      foreignColumns: [
        sourceConnectors.id,
        sourceConnectors.workspaceId,
        sourceConnectors.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "agent_tool_trust_rules_status_check",
      sql`${table.status} in ('active', 'revoked')`,
    ),
    index("agent_tool_trust_rules_scope_idx").on(
      table.workspaceId,
      table.userId,
      table.domain,
      table.toolName,
      table.status,
    ),
    index("agent_tool_trust_rules_connector_idx").on(table.connectorId),
  ],
);

export const workspaceMcpInstalls = pgTable(
  "workspace_mcp_installs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    source: text("source")
      .$type<McpInstallSource>()
      .notNull()
      .default("market"),
    marketIdentifier: text("market_identifier"),
    marketVersion: text("market_version"),
    name: text("name").notNull(),
    summary: text("summary").notNull().default(""),
    transport: text("transport").$type<McpTransport>().notNull(),
    endpointUrl: text("endpoint_url"),
    status: text("status")
      .$type<WorkspaceMcpInstallStatus>()
      .notNull()
      .default("active"),
    official: boolean("official").notNull().default(false),
    verified: boolean("verified").notNull().default(false),
    desktopOnly: boolean("desktop_only").notNull().default(false),
    webExecutable: boolean("web_executable").notNull().default(true),
    authType: text("auth_type").$type<McpAuthType>().notNull().default("none"),
    credentialStatus: text("credential_status")
      .$type<WorkspaceMcpCredentialStatus>()
      .notNull()
      .default("not_required"),
    enabled: boolean("enabled").notNull().default(true),
    manifestJson: jsonb("manifest_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    signature: text("signature"),
    signingKeyId: text("signing_key_id"),
    lastTestedAt: timestamp("last_tested_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastError: text("last_error"),
    // Chat turns in a row that could not reach this server, and when the last
    // one failed. Together they decide whether the next turn connects at all.
    turnFailureCount: integer("turn_failure_count").notNull().default(0),
    turnFailedAt: timestamp("turn_failed_at", {
      withTimezone: true,
      mode: "date",
    }),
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
      name: "workspace_mcp_installs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    check(
      "workspace_mcp_installs_source_check",
      sql`${table.source} in ('market', 'custom', 'local_import')`,
    ),
    check(
      "workspace_mcp_installs_transport_check",
      sql`${table.transport} in ('streamable_http', 'http_sse_compat', 'sse', 'stdio')`,
    ),
    check(
      "workspace_mcp_installs_status_check",
      sql`${table.status} in ('active', 'disabled', 'error')`,
    ),
    check(
      "workspace_mcp_installs_auth_type_check",
      sql`${table.authType} in ('none', 'bearer', 'api_key_header', 'custom_headers', 'oauth')`,
    ),
    check(
      "workspace_mcp_installs_credential_status_check",
      sql`${table.credentialStatus} in ('not_required', 'required', 'configured', 'invalid')`,
    ),
    uniqueIndex("workspace_mcp_installs_market_uq")
      .on(table.workspaceId, table.marketIdentifier)
      .where(sql`${table.marketIdentifier} is not null`),
    unique("workspace_mcp_installs_id_workspace_team_uq").on(
      table.id,
      table.workspaceId,
      table.teamId,
    ),
    index("workspace_mcp_installs_workspace_status_idx").on(
      table.teamId,
      table.workspaceId,
      table.status,
    ),
  ],
);

export const workspaceMcpTools = pgTable(
  "workspace_mcp_tools",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    installId: text("install_id")
      .notNull()
      .references(() => workspaceMcpInstalls.id, { onDelete: "cascade" }),
    serverToolName: text("server_tool_name").notNull(),
    normalizedToolName: text("normalized_tool_name").notNull(),
    title: text("title"),
    description: text("description"),
    inputSchema: jsonb("input_schema")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    outputSchema: jsonb("output_schema").$type<Record<
      string,
      unknown
    > | null>(),
    annotations: jsonb("annotations")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    risk: text("risk").$type<McpRiskLevel>().notNull().default("unknown"),
    enabled: boolean("enabled").notNull().default(true),
    lastDiscoveredHash: text("last_discovered_hash"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "workspace_mcp_tools_install_workspace_team_fk",
      columns: [table.installId, table.workspaceId, table.teamId],
      foreignColumns: [
        workspaceMcpInstalls.id,
        workspaceMcpInstalls.workspaceId,
        workspaceMcpInstalls.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "workspace_mcp_tools_risk_check",
      sql`${table.risk} in ('read', 'write', 'destructive', 'unknown')`,
    ),
    uniqueIndex("workspace_mcp_tools_install_tool_uq").on(
      table.installId,
      table.serverToolName,
    ),
    uniqueIndex("workspace_mcp_tools_workspace_normalized_uq").on(
      table.workspaceId,
      table.normalizedToolName,
    ),
    index("workspace_mcp_tools_install_enabled_idx").on(
      table.installId,
      table.enabled,
    ),
  ],
);

export const workspaceMcpCredentials = pgTable(
  "workspace_mcp_credentials",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    installId: text("install_id")
      .notNull()
      .references(() => workspaceMcpInstalls.id, { onDelete: "cascade" }),
    // Static (non-OAuth) MCP credentials are per-user, mirroring the OAuth
    // sessions table: on a shared workspace/thread one member's bearer token or
    // API key must never be usable by another member's turn. Keyed by
    // (installId, userId); the connection is skipped when the invoking user has
    // no credential of their own.
    userId: text("user_id").notNull(),
    authType: text("auth_type").$type<McpAuthType>().notNull(),
    encryptedSecret: text("encrypted_secret"),
    encryptedHeaders: text("encrypted_headers"),
    headerName: text("header_name"),
    status: text("status")
      .$type<WorkspaceMcpCredentialStatus>()
      .notNull()
      .default("configured"),
    configuredBy: text("configured_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "workspace_mcp_credentials_install_workspace_team_fk",
      columns: [table.installId, table.workspaceId, table.teamId],
      foreignColumns: [
        workspaceMcpInstalls.id,
        workspaceMcpInstalls.workspaceId,
        workspaceMcpInstalls.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "workspace_mcp_credentials_auth_type_check",
      sql`${table.authType} in ('none', 'bearer', 'api_key_header', 'custom_headers', 'oauth')`,
    ),
    check(
      "workspace_mcp_credentials_status_check",
      sql`${table.status} in ('not_required', 'required', 'configured', 'invalid')`,
    ),
    uniqueIndex("workspace_mcp_credentials_install_user_uq").on(
      table.installId,
      table.userId,
    ),
  ],
);

/**
 * Per-(install, user) OAuth session for MCP servers using authType "oauth".
 * Holds the authorization-server issuer we bound to, the DCR-registered client
 * (when the server supports Dynamic Client Registration; encrypted), the user's
 * encrypted access/refresh tokens, and the short-lived PKCE verifier + state
 * spanning an authorize→callback round-trip. Tokens are per-user; confidential
 * app client_id/secret for non-DCR providers live in env, never here.
 */
export const workspaceMcpOAuthSessions = pgTable(
  "workspace_mcp_oauth_sessions",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    installId: text("install_id")
      .notNull()
      .references(() => workspaceMcpInstalls.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    issuer: text("issuer"),
    // Encrypted JSON of the DCR-registered client { client_id, client_secret? }.
    encryptedClientInfo: text("encrypted_client_info"),
    // Encrypted JSON of the OAuth tokens { access_token, refresh_token?, ... }.
    encryptedTokens: text("encrypted_tokens"),
    // Transient, single-use across the authorize→callback window.
    codeVerifier: text("code_verifier"),
    state: text("state"),
    // The pending attempt's expiry and validated post-callback destination (an
    // enumerated internal route, never a URL); consumed with `state`.
    pendingExpiresAt: timestamp("pending_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    pendingReturnTo: text("pending_return_to"),
    // Non-secret reference to the last completed connection, so the page the
    // callback returns to can confirm it with the API instead of trusting a
    // query flag.
    completionRef: text("completion_ref"),
    completionAt: timestamp("completion_at", {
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
      name: "workspace_mcp_oauth_sessions_install_workspace_team_fk",
      columns: [table.installId, table.workspaceId, table.teamId],
      foreignColumns: [
        workspaceMcpInstalls.id,
        workspaceMcpInstalls.workspaceId,
        workspaceMcpInstalls.teamId,
      ],
    }).onDelete("cascade"),
    uniqueIndex("workspace_mcp_oauth_sessions_install_user_uq").on(
      table.installId,
      table.userId,
    ),
    index("workspace_mcp_oauth_sessions_state_idx")
      .on(table.state)
      .where(sql`${table.state} is not null`),
    index("workspace_mcp_oauth_sessions_completion_ref_idx")
      .on(table.completionRef)
      .where(sql`${table.completionRef} is not null`),
  ],
);

export const mcpToolRuns = pgTable(
  "mcp_tool_runs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: text("thread_id"),
    runId: text("run_id"),
    toolCallId: text("tool_call_id"),
    installId: text("install_id").references(() => workspaceMcpInstalls.id, {
      onDelete: "set null",
    }),
    toolId: text("tool_id").references(() => workspaceMcpTools.id, {
      onDelete: "set null",
    }),
    actionRunId: text("action_run_id"),
    serverToolName: text("server_tool_name").notNull(),
    normalizedToolName: text("normalized_tool_name").notNull(),
    risk: text("risk").$type<McpRiskLevel>().notNull().default("unknown"),
    status: text("status").notNull(),
    redactedInput: jsonb("redacted_input")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    redactedOutput: jsonb("redacted_output")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    latencyMs: integer("latency_ms"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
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
      name: "mcp_tool_runs_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    check(
      "mcp_tool_runs_risk_check",
      sql`${table.risk} in ('read', 'write', 'destructive', 'unknown')`,
    ),
    check(
      "mcp_tool_runs_status_check",
      sql`${table.status} in ('running', 'succeeded', 'failed', 'proposed', 'rejected', 'canceled')`,
    ),
    index("mcp_tool_runs_workspace_created_idx").on(
      table.workspaceId,
      desc(table.createdAt),
    ),
    index("mcp_tool_runs_install_created_idx").on(
      table.installId,
      desc(table.createdAt),
    ),
  ],
);

export const mcpActionRuns = pgTable(
  "mcp_action_runs",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    installId: text("install_id")
      .notNull()
      .references(() => workspaceMcpInstalls.id, { onDelete: "cascade" }),
    toolId: text("tool_id").references(() => workspaceMcpTools.id, {
      onDelete: "set null",
    }),
    serverToolName: text("server_tool_name").notNull(),
    normalizedToolName: text("normalized_tool_name").notNull(),
    risk: text("risk").$type<McpRiskLevel>().notNull().default("unknown"),
    status: text("status").$type<McpActionRunStatus>().notNull(),
    requestJson: jsonb("request_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    requestPreview: text("request_preview").notNull().default(""),
    resultJson: jsonb("result_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    approvedBy: text("approved_by"),
    executedBy: text("executed_by"),
    idempotencyKey: text("idempotency_key").notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "mcp_action_runs_install_workspace_team_fk",
      columns: [table.installId, table.workspaceId, table.teamId],
      foreignColumns: [
        workspaceMcpInstalls.id,
        workspaceMcpInstalls.workspaceId,
        workspaceMcpInstalls.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "mcp_action_runs_risk_check",
      sql`${table.risk} in ('read', 'write', 'destructive', 'unknown')`,
    ),
    check(
      "mcp_action_runs_status_check",
      sql`${table.status} in ('proposed', 'approved', 'rejected', 'running', 'succeeded', 'failed', 'canceled')`,
    ),
    uniqueIndex("mcp_action_runs_idempotency_uq").on(
      table.workspaceId,
      table.installId,
      table.idempotencyKey,
    ),
    index("mcp_action_runs_workspace_status_created_idx").on(
      table.workspaceId,
      table.status,
      desc(table.createdAt),
    ),
  ],
);

export const connectorWebhookEvents = pgTable(
  "connector_webhook_events",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id"),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    connectorId: text("connector_id").references(() => sourceConnectors.id, {
      onDelete: "cascade",
    }),
    connectorType: text("connector_type").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    eventType: text("event_type").notNull(),
    status: text("status").$type<ConnectorWebhookEventStatus>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    objectId: text("object_id"),
    objectType: text("object_type"),
    syncRunId: text("sync_run_id").references(() => connectorSyncRuns.id, {
      onDelete: "set null",
    }),
    payloadMetadataJson: jsonb("payload_metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", {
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
      name: "connector_webhook_events_workspace_team_fk",
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [workspaces.id, workspaces.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      name: "connector_webhook_events_connector_workspace_team_fk",
      columns: [table.connectorId, table.workspaceId, table.teamId],
      foreignColumns: [
        sourceConnectors.id,
        sourceConnectors.workspaceId,
        sourceConnectors.teamId,
      ],
    }).onDelete("cascade"),
    check(
      "connector_webhook_events_status_check",
      sql`${table.status} in ('received', 'queued', 'processed', 'ignored', 'failed')`,
    ),
    check(
      "connector_webhook_events_attempts_check",
      sql`${table.attempts} >= 0`,
    ),
    uniqueIndex("connector_webhook_events_provider_event_uq").on(
      table.connectorType,
      table.providerEventId,
    ),
    index("connector_webhook_events_workspace_created_idx").on(
      table.workspaceId,
      desc(table.createdAt),
    ),
    index("connector_webhook_events_connector_created_idx").on(
      table.connectorId,
      desc(table.createdAt),
    ),
    index("connector_webhook_events_status_received_idx").on(
      table.status,
      desc(table.receivedAt),
    ),
  ],
);
