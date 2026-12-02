/**
 * The production wiring for {@link runMemoryExtraction}: real database reads and
 * writes, the covered model call, and the memory service's own per-user lock.
 *
 * It is imported lazily by `run.ts` so that unit tests (which inject their own
 * dependencies) never pull the billing and model-gateway graph — or its
 * required environment — into the test process.
 */
import { and, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import {
  db,
  memoryExtractionCalls,
  threads,
  userMemories,
} from "@sourceweft/db";
import { randomUUID } from "node:crypto";
import { billingRuntime } from "../../../billing-host/bindings";
import { isUserSuspended } from "../../user-suspension/store";
import { userSettingsService } from "../../user-settings";
import { evaluateMemoryEligibility } from "../eligibility";
import { scopeWhere } from "../repository";
import { resolveMemoryProfile } from "./profile";
import { buildExtractionBatch } from "./input";
import { applyMemoryOperations } from "./apply";
import { extractMemoryOperations } from "./model";
import {
  advanceCursor,
  deferCursor,
  holdCursor,
  readCursor,
} from "./cursor";
import type { RunMemoryExtractionDeps } from "./run";

/** Soft-deleted memories are kept this long for undo and for dedupe awareness. */
const DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function createRunMemoryExtractionDeps(): RunMemoryExtractionDeps {
  return {
    now: () => new Date(),
    resolveProfile: () => resolveMemoryProfile(),
    loadContext: async (threadId) => {
      const [row] = await db
        .select({
          createdBy: threads.createdBy,
          teamId: threads.teamId,
          workspaceId: threads.workspaceId,
        })
        .from(threads)
        .where(eq(threads.id, threadId))
        .limit(1);
      if (!row?.createdBy) return null;
      // `threads.teamId` is the workspace's organizationId (enforced by the
      // workspace/team foreign key), which is the tenant the covered usage
      // records against.
      return {
        userId: row.createdBy,
        teamId: row.teamId,
        workspaceId: row.workspaceId,
      };
    },
    buildBatch: (threadId) => buildExtractionBatch(threadId),
    checkEligibility: (input) =>
      evaluateMemoryEligibility({ ...input, unattended: false }),
    isUserSuspended: (userId) => isUserSuspended(userId),
    isAutoExtractEnabled: async (userId) => {
      const { settings } = await userSettingsService.getUserSettings({ userId });
      return settings.memory.autoExtract;
    },
    countCallsInWindow: async (userId, since) => {
      const [row] = await db
        .select({
          count: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${memoryExtractionCalls.createdAt})`,
        })
        .from(memoryExtractionCalls)
        .where(
          and(
            eq(memoryExtractionCalls.userId, userId),
            gte(memoryExtractionCalls.createdAt, since),
          ),
        );
      return { count: row?.count ?? 0, oldest: row?.oldest ?? null };
    },
    loadMemoryContext: async (actor) => {
      const cutoff = new Date(Date.now() - DELETED_RETENTION_MS);
      const [liveRows, deletedRows] = await Promise.all([
        db
          .select({
            id: userMemories.id,
            content: userMemories.content,
            fromByok: userMemories.fromByok,
          })
          .from(userMemories)
          .where(
            and(scopeWhere(actor, "workspace"), isNull(userMemories.deletedAt)),
          ),
        db
          .select({
            id: userMemories.id,
            content: userMemories.content,
            fromByok: userMemories.fromByok,
          })
          .from(userMemories)
          .where(
            and(
              scopeWhere(actor, "workspace"),
              isNotNull(userMemories.deletedAt),
              gte(userMemories.deletedAt, cutoff),
            ),
          ),
      ]);
      return { live: liveRows, deleted: deletedRows };
    },
    recordCall: async ({ userId, threadId }) => {
      await db
        .insert(memoryExtractionCalls)
        .values({ id: randomUUID(), userId, threadId });
    },
    extract: (input) =>
      extractMemoryOperations({
        profile: input.profile,
        billing: billingRuntime,
        teamId: input.actor.teamId,
        workspaceId: input.actor.workspaceId,
        actorUserId: input.actor.userId,
        threadId: input.threadId,
        traceId: input.traceId,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        userMessages: input.userMessages,
        assistantExcerpts: input.assistantExcerpts,
        existingMemories: input.existingMemories,
        recentlyDeleted: input.recentlyDeleted,
      }),
    apply: (actor, batch, operations) =>
      applyMemoryOperations(actor, batch, operations),
    readAttempts: async (threadId) => {
      const row = await readCursor(db, threadId);
      return row?.attempts ?? 0;
    },
    advanceCursor: (input) => advanceCursor(db, input),
    deferCursor: (input) => deferCursor(db, input),
    retryCursor: (input) => holdCursor(db, input),
  };
}
