/**
 * The production wiring for {@link runMemoryTidy}: real database reads and
 * writes, the covered model call, and the memory service's own per-user lock.
 *
 * It is imported lazily by `run.ts` so that unit tests (which inject their own
 * dependencies) never pull the billing and model-gateway graph — or its
 * required environment — into the test process.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, userMemories, workspaces } from "@sourceweft/db";
import { billingRuntime } from "../../../billing-host/bindings";
import { logger } from "../../../shared/logger";
import { isUserSuspended } from "../../user-suspension/store";
import { userSettingsService } from "../../user-settings";
import { scopeWhere } from "../repository";
import { resolveMemoryProfile } from "./profile";
import { proposeTidyOperations } from "./model";
import { applyTidyPlan } from "./apply";
import { deferTidy, holdTidy, readTidyState, recordTidied } from "./state";
import type { TidyMemory } from "./trigger";
import type { RunMemoryTidyDeps } from "./run";
import type { TidyUnit } from "./state";

async function loadUnitMemories(unit: TidyUnit): Promise<TidyMemory[]> {
  const actor = unit;
  const columns = {
    id: userMemories.id,
    scope: userMemories.scope,
    content: userMemories.content,
    fromByok: userMemories.fromByok,
    locked: userMemories.locked,
    updatedAt: userMemories.updatedAt,
  } as const;
  // Both scopes of the unit: this workspace's memories and the person's
  // user-scope memories. Only live rows; the tidyable filter drops BYOK and
  // locked ones.
  const [workspace, user] = await Promise.all([
    db
      .select(columns)
      .from(userMemories)
      .where(and(scopeWhere(actor, "workspace"), isNull(userMemories.deletedAt))),
    db
      .select(columns)
      .from(userMemories)
      .where(and(scopeWhere(actor, "user"), isNull(userMemories.deletedAt))),
  ]);
  return [...workspace, ...user].map((row) => ({
    id: row.id,
    scope: row.scope,
    content: row.content,
    fromByok: row.fromByok,
    locked: row.locked,
    deletedAt: null,
    updatedAt: row.updatedAt,
  }));
}

export function createRunMemoryTidyDeps(): RunMemoryTidyDeps {
  return {
    now: () => new Date(),
    resolveProfile: () => resolveMemoryProfile(),
    readState: (unit) => readTidyState(db, unit),
    isSuspended: (userId) => isUserSuspended(userId),
    loadSwitches: async (unit) => {
      const [workspace] = await db
        .select({ memoryEnabled: workspaces.memoryEnabled })
        .from(workspaces)
        .where(eq(workspaces.id, unit.workspaceId))
        .limit(1);
      if (!workspace) return null;
      const { settings } = await userSettingsService.getUserSettings({
        userId: unit.userId,
      });
      return {
        memoryEnabled: settings.memory.enabled,
        workspaceMemoryEnabled: workspace.memoryEnabled,
        autoSave: settings.memory.autoExtract,
      };
    },
    loadMemories: (unit) => loadUnitMemories(unit),
    propose: (input) =>
      proposeTidyOperations({
        profile: input.profile,
        billing: billingRuntime,
        teamId: input.unit.teamId,
        workspaceId: input.unit.workspaceId,
        actorUserId: input.unit.userId,
        traceId: input.traceId,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        memories: input.memories,
      }),
    apply: (unit, plan, snapshot) => applyTidyPlan(unit, plan, snapshot),
    recordTidied: (unit, now) => recordTidied(db, unit, now),
    deferTidy: (unit, nextAttemptAt) => deferTidy(db, unit, nextAttemptAt),
    holdTidy: (unit, input) => holdTidy(db, unit, input),
    log: (message, fields) => logger.warn(message, fields),
  };
}
