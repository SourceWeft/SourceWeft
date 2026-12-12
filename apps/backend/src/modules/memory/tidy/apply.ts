/**
 * Applies a validated tidy plan in one transaction, re-checking every write
 * under the per-user lock before it touches a row. The plan was built against a
 * snapshot read outside the lock, so each target is re-read here: a row changed,
 * removed, locked, or turned BYOK-derived since the snapshot is skipped (the
 * concurrency guard).
 *
 * Rewrites run before removals so a survivor absorbs its duplicate before that
 * duplicate is deleted (the to-be-removed rows are excluded from the rewrite's
 * limit check, since they are about to go). A removal is applied only when its
 * survivor is safe to merge into: a survivor with a planned rewrite must have
 * had that rewrite applied (a skipped rewrite keeps the duplicate, because the
 * rewrite may have been what carried its information); a survivor with no
 * rewrite must still be the untouched, live row the plan was built against. So a
 * survivor that is gone, changed, locked or BYOK-derived keeps its duplicate,
 * and the last copy of a fact is never dropped.
 *
 * The writes and the `last_tidied_at` watermark commit together, under the same
 * advisory lock the memory service takes, so a chat save in flight is serialised
 * against the tidy rather than racing it.
 */
import { and, eq, isNull } from "drizzle-orm";
import { containsSensitiveContent } from "../sensitive";
import {
  evaluateMemoryLimit,
  exceedsMemoryContentMax,
  memoryContentLength,
} from "../limits";
import { normalizeMemoryContent } from "../normalize";
import {
  db,
  findLiveById,
  liveRowsInScope,
  lockUserForWrite,
  type MemoryActor,
  type MemoryTx,
  recordVersion,
  userMemories,
} from "../repository";
import { canApplyTidyToRow, type TidyPlan } from "./operations";
import { recordTidied, type TidyUnit } from "./state";

export type TidyApplyResult = {
  updated: number;
  removed: number;
  skipped: number;
};

export type ApplyTidyDeps = {
  runInTransaction?: <T>(fn: (tx: MemoryTx) => Promise<T>) => Promise<T>;
  now?: () => Date;
};

/**
 * Apply the plan and mark the unit tidied. `snapshotUpdatedAt` holds the
 * `updatedAt` each memory had when the input was read, so a row that moved on
 * since is left untouched. Returns how many memories were rewritten, removed,
 * and skipped by the re-checks.
 */
export async function applyTidyPlan(
  unit: TidyUnit,
  plan: TidyPlan,
  snapshotUpdatedAt: Map<string, Date>,
  deps: ApplyTidyDeps = {},
): Promise<TidyApplyResult> {
  const runInTransaction =
    deps.runInTransaction ?? ((fn) => db.transaction(fn));
  const appliedAt = deps.now?.() ?? new Date();
  const actor: MemoryActor = unit;

  const removalIds = new Set(plan.removes.map((remove) => remove.id));
  const plannedUpdateIds = new Set(plan.updates.map((update) => update.id));

  return runInTransaction(async (tx) => {
    await lockUserForWrite(tx, unit.userId);

    let updated = 0;
    let removed = 0;
    let skipped = 0;
    // A survivor's rewrite must land before the duplicate it absorbs is
    // removed, so updates run first; `skippedUpdateIds` records the rewrites
    // that could not be applied, so their removals are skipped too.
    const skippedUpdateIds = new Set<string>();

    for (const update of plan.updates) {
      const snapshot = snapshotUpdatedAt.get(update.id);
      const target = await findLiveById(tx, actor, update.id);
      if (!snapshot || !canApplyTidyToRow(snapshot, rowState(target))) {
        skippedUpdateIds.add(update.id);
        skipped += 1;
        continue;
      }
      const content = update.content;
      const normalized = normalizeMemoryContent(content);
      // Re-run the content bars under the lock; the plan checked them too, but
      // the stored row may have changed form.
      if (
        normalized.length === 0 ||
        exceedsMemoryContentMax(content) ||
        containsSensitiveContent(content) ||
        normalizeMemoryContent(target!.content) === normalized
      ) {
        skippedUpdateIds.add(update.id);
        skipped += 1;
        continue;
      }
      // Rows that are being removed this round will be gone once this
      // transaction commits, so they do not count against the rewrite's limit.
      const liveRows = (
        await liveRowsInScope(tx, actor, update.scope, target!.id)
      ).filter((row) => !removalIds.has(row.id));
      const decision = evaluateMemoryLimit({
        scope: update.scope,
        existingLengths: liveRows.map((row) => memoryContentLength(row.content)),
        newLength: memoryContentLength(content),
      });
      if (!decision.ok) {
        skippedUpdateIds.add(update.id);
        skipped += 1;
        continue;
      }
      await recordVersion(tx, {
        memoryId: target!.id,
        content: target!.content,
        replacedByOrigin: "auto",
      });
      await tx
        .update(userMemories)
        .set({ content, updatedAt: appliedAt })
        .where(
          and(eq(userMemories.id, target!.id), isNull(userMemories.deletedAt)),
        );
      updated += 1;
    }

    for (const remove of plan.removes) {
      const snapshot = snapshotUpdatedAt.get(remove.id);
      const target = await findLiveById(tx, actor, remove.id);
      if (!snapshot || !canApplyTidyToRow(snapshot, rowState(target))) {
        skipped += 1;
        continue;
      }
      if (plannedUpdateIds.has(remove.keptId)) {
        // The survivor had a rewrite planned this round. If it was skipped the
        // survivor may no longer carry the duplicate's information, so keep the
        // duplicate; if it applied, the survivor is live and now holds it.
        if (skippedUpdateIds.has(remove.keptId)) {
          skipped += 1;
          continue;
        }
      } else {
        // No rewrite: the survivor must still be the untouched row the plan was
        // built against, or removing the duplicate could lose information or
        // drop the last copy of the fact.
        const survivorSnapshot = snapshotUpdatedAt.get(remove.keptId);
        const survivor = await findLiveById(tx, actor, remove.keptId);
        if (
          !survivorSnapshot ||
          !canApplyTidyToRow(survivorSnapshot, rowState(survivor))
        ) {
          skipped += 1;
          continue;
        }
      }
      await tx
        .update(userMemories)
        .set({ deletedAt: appliedAt, updatedAt: appliedAt })
        .where(
          and(eq(userMemories.id, remove.id), isNull(userMemories.deletedAt)),
        );
      removed += 1;
    }

    await recordTidied(tx, unit, appliedAt);
    return { updated, removed, skipped };
  });
}

/** The fields {@link canApplyTidyToRow} needs, from a live-only row read. */
function rowState(
  row: { updatedAt: Date; locked: boolean; fromByok: boolean } | undefined,
) {
  if (!row) return null;
  return {
    updatedAt: row.updatedAt,
    deletedAt: null,
    locked: row.locked,
    fromByok: row.fromByok,
  };
}
