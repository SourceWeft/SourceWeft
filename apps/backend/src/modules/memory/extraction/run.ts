/**
 * The automatic-extraction state machine for one chat.
 *
 * Every privacy rule is enforced here, in order, before any chat text reaches
 * the platform model:
 *
 * - no `memory-default` profile → off, cursor untouched;
 * - the cursor's backoff is not yet due → deferred, nothing touched (so any
 *   caller is safe even if it did not pre-filter on `nextAttemptAt`);
 * - the turn is not an attended, private, owned, memory-on chat → skip and
 *   advance past these messages;
 * - the account is suspended, or the member turned auto-extract off → skip and
 *   advance;
 * - any turn in the window ran on the member's own provider (BYOK) → skip and
 *   advance, never sending it to the platform;
 * - the member is over the daily call cap → defer, do not advance;
 * - the model call, its parse, or the apply transaction fails → back off and
 *   retry up to three times, then advance past the batch.
 *
 * Every effect is an injected dependency so the whole machine is unit-testable
 * without a database or a model.
 */
import type { MemoryEligibility } from "../decision";
import type { MemoryActor } from "../repository";
import type {
  ExtractionAssistantExcerpt,
  ExtractionBatch,
  ExtractionUserMessage,
} from "./input";
import type { ApplyBatch, ApplyResult } from "./apply";
import type { MemoryOperation, MemoryRef } from "./model";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";

/** At most this many extraction calls per member in a rolling 24 hours. */
export const DAILY_CALL_LIMIT = 20;
/** Give up on a batch after this many failed attempts, then advance past it. */
export const MAX_FAILURE_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 5 * 60 * 1000;
/** How long a thread with nothing to read is left alone. */
const IDLE_RECHECK_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RunMemoryExtractionResult = {
  status: "applied" | "skipped" | "deferred" | "retry";
  reason?: string;
};

/** A memory row as loaded for the model's context. */
export type MemoryContextRow = {
  id: string;
  content: string;
  fromByok: boolean;
};

export type ExtractionContext = {
  userId: string;
  /** The workspace's organizationId — the tenant the (covered) usage records to. */
  teamId: string;
  workspaceId: string;
};

export type ExtractModelInput = {
  profile: RuntimeModelGatewayProfile;
  actor: MemoryActor;
  threadId: string;
  traceId: string;
  referenceId: string;
  idempotencyKey: string;
  userMessages: ExtractionUserMessage[];
  assistantExcerpts: ExtractionAssistantExcerpt[];
  existingMemories: MemoryRef[];
  /** User-scope memories: shown so they are not repeated, never updated. */
  everywhereMemories: MemoryRef[];
  recentlyDeleted: MemoryRef[];
};

export type CursorState = { attempts: number; nextAttemptAt: Date | null };

export type RunMemoryExtractionDeps = {
  now: () => Date;
  resolveProfile: () => Promise<RuntimeModelGatewayProfile | null>;
  loadContext: (threadId: string) => Promise<ExtractionContext | null>;
  readCursorState: (threadId: string) => Promise<CursorState | null>;
  buildBatch: (threadId: string) => Promise<ExtractionBatch | null>;
  checkEligibility: (input: {
    userId: string;
    workspaceId: string;
    threadId: string;
  }) => Promise<MemoryEligibility>;
  isUserSuspended: (userId: string) => Promise<boolean>;
  isAutoExtractEnabled: (userId: string) => Promise<boolean>;
  /**
   * Atomically count the member's calls in `[since, now]` and, when under
   * `limit`, record one more — under the per-user lock, so two runs cannot both
   * slip past the cap. `oldest` is the earliest counted call (for the defer
   * time) when the cap is reached.
   */
  reserveDailyCall: (input: {
    userId: string;
    threadId: string;
    since: Date;
    limit: number;
  }) => Promise<{ allowed: boolean; oldest: Date | null }>;
  /**
   * `live` is this workspace's memories, `everywhere` the live user-scope ones,
   * `deleted` the recently removed ones of both scopes.
   */
  loadMemoryContext: (actor: MemoryActor) => Promise<{
    live: MemoryContextRow[];
    everywhere: MemoryContextRow[];
    deleted: MemoryContextRow[];
  }>;
  extract: (input: ExtractModelInput) => Promise<MemoryOperation[]>;
  apply: (
    actor: MemoryActor,
    batch: ApplyBatch,
    operations: MemoryOperation[],
  ) => Promise<ApplyResult>;
  advanceCursor: (input: {
    threadId: string;
    userId: string;
    last: { id: string; createdAt: Date };
    lastErrorCode?: string | null;
  }) => Promise<void>;
  deferCursor: (input: {
    threadId: string;
    userId: string;
    nextAttemptAt: Date;
  }) => Promise<void>;
  retryCursor: (input: {
    threadId: string;
    userId: string;
    attempts: number;
    nextAttemptAt: Date;
  }) => Promise<void>;
  /** Failure logging; name/code only, never message text. */
  log?: (message: string, fields: Record<string, string>) => void;
};

/** Backoff for the nth failed attempt: 5m, 10m, 20m, … */
export function backoffDelayMs(attempts: number): number {
  return BASE_BACKOFF_MS * 2 ** (attempts - 1);
}

/**
 * Coerce a timestamp that may arrive as a Date, a driver string, or an invalid
 * value into a Date, or null. The daily-cap `oldest` is a `min(timestamptz)`
 * aggregate, which the node-postgres driver can hand back as a string; guarding
 * here keeps `.getTime()` from throwing at the defer site.
 */
export function toValidDate(
  value: Date | string | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A short, safe error code for `last_error_code` and logs: the gateway error's
 * own `code` when it is a fixed token, else the error name — never any message
 * text, which could carry chat content.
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
  return "EXTRACTION_FAILED";
}

/** The memories shown to the model: rows that are not BYOK. */
export function selectModelInputMemories(
  rows: MemoryContextRow[],
): MemoryRef[] {
  return rows
    .filter((row) => !row.fromByok)
    .map((row) => ({ id: row.id, content: row.content }));
}

export async function runMemoryExtraction(
  threadId: string,
  deps?: RunMemoryExtractionDeps,
): Promise<RunMemoryExtractionResult> {
  const d =
    deps ??
    (await import("./run-default-deps")).createRunMemoryExtractionDeps();

  const profile = await d.resolveProfile();
  const context = await d.loadContext(threadId);
  if (!profile) {
    // The sweep saw a profile that is gone now. Park the thread briefly so it
    // is not queued again every sweep; no position or attempts change.
    if (context) {
      await d.deferCursor({
        threadId,
        userId: context.userId,
        nextAttemptAt: new Date(d.now().getTime() + IDLE_RECHECK_MS),
      });
    }
    return { status: "skipped", reason: "profile_unavailable" };
  }
  if (!context) return { status: "skipped", reason: "thread_missing" };

  const now = d.now();

  // Honour the cursor's backoff ourselves, so a caller that did not pre-filter
  // on `nextAttemptAt` still cannot re-run a thread before it is due.
  const cursorState = await d.readCursorState(threadId);
  if (cursorState?.nextAttemptAt && cursorState.nextAttemptAt > now) {
    return { status: "deferred", reason: "not_due" };
  }

  const actor: MemoryActor = {
    userId: context.userId,
    teamId: context.teamId,
    workspaceId: context.workspaceId,
  };

  // The WHOLE run from here is wrapped in the backoff path: a throw in building
  // the batch, checking eligibility, loading context, reserving the cap, the
  // model call or the apply transaction all back off and retry (and advance
  // past the batch after the third try) rather than leaving the cursor untouched
  // so the sweep re-queues the thread on every tick.
  let batch: ExtractionBatch | null = null;
  try {
    batch = await d.buildBatch(threadId);
    if (!batch) {
      // The sweep's SQL and the batch builder disagree about this thread; a
      // short park stops it being queued again on every sweep.
      await d.deferCursor({
        threadId,
        userId: context.userId,
        nextAttemptAt: new Date(now.getTime() + IDLE_RECHECK_MS),
      });
      return { status: "skipped", reason: "no_messages" };
    }
    const built = batch;
    const advance = async (
      reason: string,
    ): Promise<RunMemoryExtractionResult> => {
      await d.advanceCursor({
        threadId,
        userId: context.userId,
        last: built.last,
      });
      return { status: "skipped", reason };
    };

    const eligibility = await d.checkEligibility({
      userId: context.userId,
      workspaceId: context.workspaceId,
      threadId,
    });
    if (!eligibility.ok) return await advance(eligibility.reason);

    if (await d.isUserSuspended(context.userId))
      return await advance("suspended");
    if (!(await d.isAutoExtractEnabled(context.userId))) {
      return await advance("auto_extract_off");
    }
    if (built.byok) return await advance("byok");
    if (built.foreignAuthor) return await advance("foreign_author");
    if (built.userMessages.length === 0)
      return await advance("no_user_content");

    const memoryContext = await d.loadMemoryContext(actor);
    const existingMemories = selectModelInputMemories(memoryContext.live);
    const everywhereMemories = selectModelInputMemories(
      memoryContext.everywhere,
    );
    const recentlyDeleted = selectModelInputMemories(memoryContext.deleted);
    const inputMemoryIds = new Set(existingMemories.map((memory) => memory.id));

    // Reserve the cap right before the model call: count-and-record are one
    // atomic step under the per-user lock (so two racing runs cannot both slip
    // past the cap), and nothing between here and the call can throw and burn a
    // reservation without a call.
    const reservation = await d.reserveDailyCall({
      userId: context.userId,
      threadId,
      since: new Date(now.getTime() - DAY_MS),
      limit: DAILY_CALL_LIMIT,
    });
    if (!reservation.allowed) {
      const base = toValidDate(reservation.oldest) ?? now;
      await d.deferCursor({
        threadId,
        userId: context.userId,
        nextAttemptAt: new Date(base.getTime() + DAY_MS),
      });
      return { status: "deferred", reason: "daily_cap" };
    }

    const idempotencyKey = `memory-extract_${threadId}_${built.last.id}`;
    const applyBatch: ApplyBatch = {
      threadId,
      userMessages: built.userMessages.map((message) => ({
        id: message.id,
        text: message.text,
      })),
      last: built.last,
      cursorBefore: built.cursorBefore,
      inputMemoryIds,
    };

    const operations = await d.extract({
      profile,
      actor,
      threadId,
      traceId: idempotencyKey,
      referenceId: `memory-extraction:${threadId}`,
      idempotencyKey,
      userMessages: built.userMessages,
      assistantExcerpts: built.assistantExcerpts,
      existingMemories,
      everywhereMemories,
      recentlyDeleted,
    });
    const result = await d.apply(actor, applyBatch, operations);
    if (!result.advanced) return { status: "skipped", reason: "superseded" };
    return { status: "applied" };
  } catch (error) {
    const code = toErrorCode(error);
    const attempts = (cursorState?.attempts ?? 0) + 1;
    d.log?.("memory extraction attempt failed", {
      threadId,
      code,
      attempt: String(attempts),
    });
    if (attempts >= MAX_FAILURE_ATTEMPTS) {
      if (batch) {
        // Give up on this batch and move past it so a chat that keeps failing
        // is not re-sent forever.
        await d.advanceCursor({
          threadId,
          userId: context.userId,
          last: batch.last,
          lastErrorCode: code,
        });
      } else {
        // The failure was before a batch could be built, so there is nothing to
        // skip past; park the thread instead of advancing or looping.
        await d.deferCursor({
          threadId,
          userId: context.userId,
          nextAttemptAt: new Date(now.getTime() + IDLE_RECHECK_MS),
        });
      }
      return { status: "skipped", reason: "model_failed" };
    }
    await d.retryCursor({
      threadId,
      userId: context.userId,
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffDelayMs(attempts)),
    });
    return { status: "retry", reason: code };
  }
}
