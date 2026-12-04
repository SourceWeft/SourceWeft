/**
 * The production wiring for {@link runMemoryExtraction}: real database reads and
 * writes, the covered model call, and the memory service's own per-user lock.
 *
 * It is imported lazily by `run.ts` so that unit tests (which inject their own
 * dependencies) never pull the billing and model-gateway graph — or its
 * required environment — into the test process.
 */
import { and, desc, eq, gte, isNotNull, isNull, type SQL } from "drizzle-orm";
import { db, threads, userMemories } from "@sourceweft/db";
import { billingRuntime } from "../../../billing-host/bindings";
import { logger } from "../../../shared/logger";
import { isUserSuspended } from "../../user-suspension/store";
import { userSettingsService } from "../../user-settings";
import { evaluateMemoryEligibility } from "../eligibility";
import { accessibleWhere, scopeWhere } from "../repository";
import { resolveMemoryProfile } from "./profile";
import { buildExtractionBatch } from "./input";
import { applyMemoryOperations } from "./apply";
import { extractMemoryOperations } from "./model";
import { reserveExtractionCall } from "./calls";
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
    readCursorState: async (threadId) => {
      const row = await readCursor(db, threadId);
      if (!row) return null;
      return { attempts: row.attempts, nextAttemptAt: row.nextAttemptAt };
    },
    buildBatch: (threadId) => buildExtractionBatch(threadId),
    checkEligibility: (input) =>
      evaluateMemoryEligibility({ ...input, unattended: false }),
    isUserSuspended: (userId) => isUserSuspended(userId),
    isAutoExtractEnabled: async (userId) => {
      const { settings } = await userSettingsService.getUserSettings({ userId });
      return settings.memory.autoExtract;
    },
    reserveDailyCall: (input) => reserveExtractionCall(input),
    loadMemoryContext: async (actor) => {
      const cutoff = new Date(Date.now() - DELETED_RETENTION_MS);
      const select = (where: SQL | undefined) =>
        db
          .select({
            id: userMemories.id,
            content: userMemories.content,
            fromByok: userMemories.fromByok,
          })
          .from(userMemories)
          .where(where);
      const [live, everywhere, deleted] = await Promise.all([
        select(
          and(scopeWhere(actor, "workspace"), isNull(userMemories.deletedAt)),
        ),
        select(and(scopeWhere(actor, "user"), isNull(userMemories.deletedAt))),
        select(
          and(
            accessibleWhere(actor),
            isNotNull(userMemories.deletedAt),
            gte(userMemories.deletedAt, cutoff),
          ),
          // Newest first: the prompt budget drops from the end.
        ).orderBy(desc(userMemories.deletedAt)),
      ]);
      return { live, everywhere, deleted };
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
        everywhereMemories: input.everywhereMemories,
        recentlyDeleted: input.recentlyDeleted,
      }),
    apply: (actor, batch, operations) =>
      applyMemoryOperations(actor, batch, operations),
    advanceCursor: (input) => advanceCursor(db, input),
    deferCursor: (input) => deferCursor(db, input),
    retryCursor: (input) => holdCursor(db, input),
    log: (message, fields) => logger.warn(message, fields),
  };
}
