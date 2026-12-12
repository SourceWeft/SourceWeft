/**
 * The background-tidy state machine for one (user, workspace) unit.
 *
 * Every rule the spec binds is enforced here, in order, before any saved memory
 * reaches the platform model:
 *
 * - no `memory-default` profile → off, parked briefly, nothing tidied;
 * - the backoff is not yet due → deferred, nothing touched;
 * - the account is suspended, or memory, the workspace's memory, or "save on its
 *   own" is off → skip and park (no watermark change);
 * - fewer than two tidyable memories, or no change since the last tidy, or not
 *   yet 24h on → skip and park;
 * - BYOK-derived and locked memories are filtered out before the model sees
 *   anything, and are never modified;
 * - the model call, its parse, or the apply transaction fails → back off and
 *   retry up to three times, then mark the round processed so it is not retried
 *   forever.
 *
 * Every effect is an injected dependency, so the whole machine is unit tested
 * without a database or a model.
 */
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";
import {
  planTidyOperations,
  type TidyInputMemory,
  type TidyOperation,
} from "./operations";
import type { TidyApplyResult } from "./apply";
import type { TidyState, TidyUnit } from "./state";
import {
  evaluateTidyTrigger,
  maxUpdatedAt,
  type TidyMemory,
  tidyableMemories,
  tidyRunSkipReason,
} from "./trigger";

/** Give up on a round after this many failed attempts, then mark it processed. */
export const MAX_FAILURE_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 5 * 60 * 1000;
/** Park a unit skipped for a switch or suspension; re-checked within this. */
const PARK_SKIP_MS = 6 * 60 * 60 * 1000;
/** Park a unit with nothing to tidy (or whose profile vanished) for a day. */
const PARK_IDLE_MS = 24 * 60 * 60 * 1000;

export type RunMemoryTidyResult = {
  status: "applied" | "skipped" | "deferred" | "retry";
  reason?: string;
  updated?: number;
  removed?: number;
};

export type TidyProposeInput = {
  profile: RuntimeModelGatewayProfile;
  unit: TidyUnit;
  memories: TidyInputMemory[];
  traceId: string;
  referenceId: string;
  idempotencyKey: string;
};

export type RunMemoryTidyDeps = {
  now: () => Date;
  resolveProfile: () => Promise<RuntimeModelGatewayProfile | null>;
  readState: (unit: TidyUnit) => Promise<TidyState | null>;
  isSuspended: (userId: string) => Promise<boolean>;
  loadSwitches: (unit: TidyUnit) => Promise<{
    memoryEnabled: boolean;
    workspaceMemoryEnabled: boolean;
    autoSave: boolean;
  } | null>;
  loadMemories: (unit: TidyUnit) => Promise<TidyMemory[]>;
  propose: (input: TidyProposeInput) => Promise<TidyOperation[]>;
  apply: (
    unit: TidyUnit,
    plan: ReturnType<typeof planTidyOperations>,
    snapshotUpdatedAt: Map<string, Date>,
  ) => Promise<TidyApplyResult>;
  recordTidied: (unit: TidyUnit, now: Date) => Promise<void>;
  deferTidy: (unit: TidyUnit, nextAttemptAt: Date) => Promise<void>;
  holdTidy: (
    unit: TidyUnit,
    input: { attempts: number; nextAttemptAt: Date; lastErrorCode: string },
  ) => Promise<void>;
  /** Failure logging; name/code only, never content. */
  log?: (message: string, fields: Record<string, string>) => void;
};

/** Backoff for the nth failed attempt: 5m, 10m, 20m, … */
export function backoffDelayMs(attempts: number): number {
  return BASE_BACKOFF_MS * 2 ** (attempts - 1);
}

/**
 * A short, safe error code for `last_error_code` and logs: the error's own
 * `code` when it is a fixed token, else the error name — never any message
 * text, which could carry memory content.
 */
export function toErrorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z_]{3,40}$/.test(code)) return code;
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) {
      return name;
    }
  }
  return "TIDY_FAILED";
}

export async function runMemoryTidy(
  unit: TidyUnit,
  deps?: RunMemoryTidyDeps,
): Promise<RunMemoryTidyResult> {
  const d =
    deps ?? (await import("./run-default-deps")).createRunMemoryTidyDeps();

  const profile = await d.resolveProfile();
  if (!profile) {
    await d.deferTidy(unit, new Date(d.now().getTime() + PARK_IDLE_MS));
    return { status: "skipped", reason: "profile_unavailable" };
  }

  const now = d.now();
  const state = await d.readState(unit);
  if (state?.nextAttemptAt && state.nextAttemptAt.getTime() > now.getTime()) {
    return { status: "deferred", reason: "not_due" };
  }

  try {
    const switches = await d.loadSwitches(unit);
    if (!switches) {
      await d.deferTidy(unit, new Date(now.getTime() + PARK_IDLE_MS));
      return { status: "skipped", reason: "unit_missing" };
    }
    const suspended = await d.isSuspended(unit.userId);
    const skip = tidyRunSkipReason({ suspended, ...switches });
    if (skip) {
      await d.deferTidy(unit, new Date(now.getTime() + PARK_SKIP_MS));
      return { status: "skipped", reason: skip };
    }

    const tidyable = tidyableMemories(await d.loadMemories(unit));
    const newest = maxUpdatedAt(tidyable);
    const trigger = evaluateTidyTrigger({
      tidyableCount: tidyable.length,
      newestUpdatedAt: newest,
      lastTidiedAt: state?.lastTidiedAt ?? null,
      now,
    });
    if (!trigger.ok) {
      await d.deferTidy(unit, new Date(now.getTime() + PARK_IDLE_MS));
      return { status: "skipped", reason: trigger.reason };
    }

    const input: TidyInputMemory[] = tidyable.map((memory) => ({
      id: memory.id,
      scope: memory.scope,
      content: memory.content,
    }));
    const snapshotUpdatedAt = new Map(
      tidyable.map((memory) => [memory.id, memory.updatedAt]),
    );
    // Keyed to the state of the memories, so a BullMQ replay of the same job
    // reuses the key (and does not bill twice), while a genuinely new change
    // gets a new one. `newest` is non-null here (at least two tidyable rows).
    const stamp = newest!.getTime();
    const idempotencyKey = `memory-tidy_${unit.userId}_${unit.workspaceId}_${stamp}`;

    const operations = await d.propose({
      profile,
      unit,
      memories: input,
      traceId: idempotencyKey,
      referenceId: `memory-tidy:${unit.userId}:${unit.workspaceId}`,
      idempotencyKey,
    });
    const plan = planTidyOperations(input, operations);
    if (plan.updates.length === 0 && plan.removes.length === 0) {
      // Nothing to change, but the round is done: mark it so the unit is not
      // re-tidied until something changes and 24h passes again.
      await d.recordTidied(unit, now);
      return { status: "skipped", reason: "no_operations" };
    }

    const result = await d.apply(unit, plan, snapshotUpdatedAt);
    return {
      status: "applied",
      updated: result.updated,
      removed: result.removed,
    };
  } catch (error) {
    const code = toErrorCode(error);
    const attempts = (state?.attempts ?? 0) + 1;
    d.log?.("memory tidy attempt failed", {
      userId: unit.userId,
      workspaceId: unit.workspaceId,
      code,
      attempt: String(attempts),
    });
    if (attempts >= MAX_FAILURE_ATTEMPTS) {
      // Give up on this round and mark it processed so a unit that keeps failing
      // is not retried forever; a later change restarts it.
      await d.recordTidied(unit, now);
      return { status: "skipped", reason: "model_failed" };
    }
    await d.holdTidy(unit, {
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffDelayMs(attempts)),
      lastErrorCode: code,
    });
    return { status: "retry", reason: code };
  }
}
