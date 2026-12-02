import { sql } from "drizzle-orm";
import {
  memoryOriginSchema,
  memoryScopeSchema,
} from "@sourceweft/contracts/memory";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sqlEnumList } from "./shared";
import { threads } from "./threads";

type MemoryScope = (typeof memoryScopeSchema.options)[number];
type MemoryOrigin = (typeof memoryOriginSchema.options)[number];

/**
 * One thing the chat agent remembers about a person. A `user` memory has no
 * team or workspace; a `workspace` memory belongs to one person in one
 * workspace and is not shared with other members. `deleted_at` marks a removed
 * memory. Deleting the source thread keeps the memory and drops the link.
 */
export const userMemories = pgTable(
  "user_memories",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    scope: text("scope").$type<MemoryScope>().notNull(),
    teamId: text("team_id"),
    workspaceId: text("workspace_id"),
    content: text("content").notNull(),
    origin: text("origin").$type<MemoryOrigin>().notNull(),
    locked: boolean("locked").notNull().default(false),
    fromByok: boolean("from_byok").notNull().default(false),
    sourceThreadId: text("source_thread_id").references(() => threads.id, {
      onDelete: "set null",
    }),
    sourceMessageId: text("source_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("user_memories_user_scope_idx").on(
      table.userId,
      table.scope,
      table.workspaceId,
    ),
    index("user_memories_source_thread_idx").on(table.sourceThreadId),
    check(
      "user_memories_scope_check",
      sql`${table.scope} in (${sqlEnumList(memoryScopeSchema.options)})`,
    ),
    check(
      "user_memories_origin_check",
      sql`${table.origin} in (${sqlEnumList(memoryOriginSchema.options)})`,
    ),
    check(
      "user_memories_scope_workspace_check",
      sql`(${table.scope} = 'user' and ${table.teamId} is null and ${table.workspaceId} is null) or (${table.scope} = 'workspace' and ${table.teamId} is not null and ${table.workspaceId} is not null)`,
    ),
  ],
);

/** Earlier contents of a memory, one row per replacement. */
export const userMemoryVersions = pgTable(
  "user_memory_versions",
  {
    id: text("id").primaryKey(),
    memoryId: text("memory_id")
      .notNull()
      .references(() => userMemories.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    replacedAt: timestamp("replaced_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    replacedByOrigin: text("replaced_by_origin")
      .$type<MemoryOrigin>()
      .notNull(),
  },
  (table) => [
    index("user_memory_versions_memory_replaced_idx").on(
      table.memoryId,
      table.replacedAt,
    ),
    check(
      "user_memory_versions_origin_check",
      sql`${table.replacedByOrigin} in (${sqlEnumList(memoryOriginSchema.options)})`,
    ),
  ],
);

/**
 * How far automatic extraction has read in one chat. The cursor never passes
 * a reply that is still being written, and failures back off through
 * `attempts` and `next_attempt_at`. Deleting the thread deletes the cursor.
 */
export const memoryExtractionCursors = pgTable("memory_extraction_cursors", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  processedMessageId: text("processed_message_id").notNull(),
  processedMessageCreatedAt: timestamp("processed_message_created_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", {
    withTimezone: true,
    mode: "date",
  }),
  lastErrorCode: text("last_error_code"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
});

/** One model call made for automatic extraction, counted for the daily cap. */
export const memoryExtractionCalls = pgTable(
  "memory_extraction_calls",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    threadId: text("thread_id").references(() => threads.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("memory_extraction_calls_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
    // Cleanup deletes a thread's call records by thread id (account, team and
    // member removal), so that filter gets its own index.
    index("memory_extraction_calls_thread_idx").on(table.threadId),
  ],
);
