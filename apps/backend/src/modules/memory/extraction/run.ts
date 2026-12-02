/**
 * The automatic-extraction state machine for one chat.
 *
 * Every privacy rule is enforced here, in order, before any chat text reaches
 * the platform model:
 *
 * - no `memory-default` profile → off, cursor untouched;
 * - the turn is not an attended, private, owned, memory-on chat → skip and
 *   advance past these messages;
 * - the account is suspended, or the member turned auto-extract off → skip and
 *   advance;
 * - any turn in the window ran on the member's own provider (BYOK) → skip and
 *   advance, never sending it to the platform;
 * - the member is over the daily call cap → defer, do not advance;
 * - the model call or its parse fails → back off and retry up to three times,
 *   then advance past the batch.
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
const DAY_MS = 24 * 60 * 60 * 1000;

export type RunMemoryExtractionResult = {
  status: "applied" | "skipped" | "deferred" | "retry";
  reason?: string;
};

/** A workspace-scope memory row as loaded for the model's context. */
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
  recentlyDeleted: MemoryRef[];
};

export type RunMemoryExtractionDeps = {
  now: () => Date;
  resolveProfile: () => Promise<RuntimeModelGatewayProfile | null>;
  loadContext: (threadId: string) => Promise<ExtractionContext | null>;
  buildBatch: (threadId: string) => Promise<ExtractionBatch | null>;
  checkEligibility: (input: {
    userId: string;
    workspaceId: string;
    threadId: string;
  }) => Promise<MemoryEligibility>;
  isUserSuspended: (userId: string) => Promise<boolean>;
  isAutoExtractEnabled: (userId: string) => Promise<boolean>;
  countCallsInWindow: (
    userId: string,
    since: Date,
  ) => Promise<{ count: number; oldest: Date | null }>;
  loadMemoryContext: (
    actor: MemoryActor,
  ) => Promise<{ live: MemoryContextRow[]; deleted: MemoryContextRow[] }>;
  recordCall: (input: { userId: string; threadId: string }) => Promise<void>;
  extract: (input: ExtractModelInput) => Promise<MemoryOperation[]>;
  apply: (
    actor: MemoryActor,
    batch: ApplyBatch,
    operations: MemoryOperation[],
  ) => Promise<ApplyResult>;
  readAttempts: (threadId: string) => Promise<number>;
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
};

/** Backoff for the nth failed attempt: 5m, 10m, 20m, … */
export function backoffDelayMs(attempts: number): number {
  return BASE_BACKOFF_MS * 2 ** (attempts - 1);
}

/** The memories shown to the model: workspace-scope rows that are not BYOK. */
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
    deps ?? (await import("./run-default-deps")).createRunMemoryExtractionDeps();

  const profile = await d.resolveProfile();
  if (!profile) return { status: "skipped", reason: "profile_unavailable" };

  const context = await d.loadContext(threadId);
  if (!context) return { status: "skipped", reason: "thread_missing" };

  const batch = await d.buildBatch(threadId);
  if (!batch) return { status: "skipped", reason: "no_messages" };

  const actor: MemoryActor = {
    userId: context.userId,
    teamId: context.teamId,
    workspaceId: context.workspaceId,
  };
  const advance = (reason: string) =>
    d
      .advanceCursor({
        threadId,
        userId: context.userId,
        last: batch.last,
      })
      .then<RunMemoryExtractionResult>(() => ({ status: "skipped", reason }));

  const eligibility = await d.checkEligibility({
    userId: context.userId,
    workspaceId: context.workspaceId,
    threadId,
  });
  if (!eligibility.ok) return advance(eligibility.reason);

  if (await d.isUserSuspended(context.userId)) return advance("suspended");
  if (!(await d.isAutoExtractEnabled(context.userId))) {
    return advance("auto_extract_off");
  }
  if (batch.byok) return advance("byok");
  if (batch.userMessages.length === 0) return advance("no_user_content");

  const now = d.now();
  const { count, oldest } = await d.countCallsInWindow(
    context.userId,
    new Date(now.getTime() - DAY_MS),
  );
  if (count >= DAILY_CALL_LIMIT) {
    const base = oldest ?? now;
    await d.deferCursor({
      threadId,
      userId: context.userId,
      nextAttemptAt: new Date(base.getTime() + DAY_MS),
    });
    return { status: "deferred", reason: "daily_cap" };
  }

  const memoryContext = await d.loadMemoryContext(actor);
  const existingMemories = selectModelInputMemories(memoryContext.live);
  const recentlyDeleted = selectModelInputMemories(memoryContext.deleted);
  const inputMemoryIds = new Set(existingMemories.map((memory) => memory.id));

  const idempotencyKey = `memory-extract_${threadId}_${batch.last.id}`;

  await d.recordCall({ userId: context.userId, threadId });

  let operations: MemoryOperation[];
  try {
    operations = await d.extract({
      profile,
      actor,
      threadId,
      traceId: idempotencyKey,
      referenceId: `memory-extraction:${threadId}`,
      idempotencyKey,
      userMessages: batch.userMessages,
      assistantExcerpts: batch.assistantExcerpts,
      existingMemories,
      recentlyDeleted,
    });
  } catch (error) {
    const attempts = (await d.readAttempts(threadId)) + 1;
    const lastErrorCode =
      error instanceof Error ? error.name : "extraction_failed";
    if (attempts >= MAX_FAILURE_ATTEMPTS) {
      await d.advanceCursor({
        threadId,
        userId: context.userId,
        last: batch.last,
        lastErrorCode,
      });
      return { status: "skipped", reason: "model_failed" };
    }
    await d.retryCursor({
      threadId,
      userId: context.userId,
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffDelayMs(attempts)),
    });
    return { status: "retry", reason: lastErrorCode };
  }

  const applyBatch: ApplyBatch = {
    threadId,
    userMessages: batch.userMessages.map((message) => ({
      id: message.id,
      text: message.text,
    })),
    last: batch.last,
    cursorBefore: batch.cursorBefore,
    inputMemoryIds,
  };
  const result = await d.apply(actor, applyBatch, operations);
  if (!result.advanced) return { status: "skipped", reason: "superseded" };
  return { status: "applied" };
}
