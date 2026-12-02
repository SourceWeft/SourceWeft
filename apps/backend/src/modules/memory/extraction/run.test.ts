import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";
import type { ExtractionBatch } from "./input";
import type { ApplyResult } from "./apply";
import {
  backoffDelayMs,
  type ExtractModelInput,
  type RunMemoryExtractionDeps,
  runMemoryExtraction,
  selectModelInputMemories,
} from "./run";
import type { MemoryOperation } from "./model";

const NOW = new Date("2026-06-01T12:00:00.000Z");

const profile: RuntimeModelGatewayProfile = {
  id: "p",
  kind: "chat",
  gatewayConfigId: "g",
  profileAlias: "memory-default",
  modelAlias: "memory-default",
  requestedDimensions: null,
  vectorStrategy: "auto",
  isDefault: false,
  isActive: true,
  configJson: {},
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
};

function makeBatch(overrides: Partial<ExtractionBatch> = {}): ExtractionBatch {
  return {
    userMessages: [
      { id: "m1", createdAt: NOW.toISOString(), text: "I use Postgres" },
    ],
    assistantExcerpts: [],
    last: { id: "m1", createdAt: NOW },
    byok: false,
    cursorBefore: null,
    ...overrides,
  };
}

const okApply: ApplyResult = {
  added: 1,
  updated: 0,
  dropped: 0,
  advanced: true,
};

function makeDeps(
  overrides: Partial<RunMemoryExtractionDeps> = {},
): RunMemoryExtractionDeps {
  return {
    now: () => NOW,
    resolveProfile: vi.fn(async () => profile),
    loadContext: vi.fn(async () => ({
      userId: "user",
      teamId: "org",
      workspaceId: "ws",
    })),
    buildBatch: vi.fn(async () => makeBatch()),
    checkEligibility: vi.fn(async () => ({ ok: true }) as const),
    isUserSuspended: vi.fn(async () => false),
    isAutoExtractEnabled: vi.fn(async () => true),
    countCallsInWindow: vi.fn(async () => ({ count: 0, oldest: null })),
    loadMemoryContext: vi.fn(async () => ({ live: [], deleted: [] })),
    recordCall: vi.fn(async () => {}),
    extract: vi.fn(async () => []),
    apply: vi.fn(async () => okApply),
    readAttempts: vi.fn(async () => 0),
    advanceCursor: vi.fn(async () => {}),
    deferCursor: vi.fn(async () => {}),
    retryCursor: vi.fn(async () => {}),
    ...overrides,
  };
}

test("no profile means extraction is off and the cursor is untouched", async () => {
  const deps = makeDeps({ resolveProfile: vi.fn(async () => null) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "profile_unavailable" });
  assert.equal((deps.buildBatch as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length, 0);
});

test("the happy path calls the model once and applies, regardless of credits", async () => {
  // Covered mode runs even for a member with no credits: there is no credit
  // gate in the run loop at all.
  const deps = makeDeps();
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "applied" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 1);
  assert.equal((deps.recordCall as ReturnType<typeof vi.fn>).mock.calls.length, 1);
  assert.equal((deps.apply as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("an ineligible chat is skipped and the cursor advances", async () => {
  const deps = makeDeps({
    checkEligibility: vi.fn(async () => ({ ok: false, reason: "shared" }) as const),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "shared" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("a suspended account is skipped without a model call", async () => {
  const deps = makeDeps({ isUserSuspended: vi.fn(async () => true) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "suspended" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("auto-extract off is skipped and advanced", async () => {
  const deps = makeDeps({ isAutoExtractEnabled: vi.fn(async () => false) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "auto_extract_off" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
});

test("a BYOK batch is never sent to the platform model", async () => {
  const deps = makeDeps({ buildBatch: vi.fn(async () => makeBatch({ byok: true })) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "byok" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.recordCall as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("the 21st call in a day defers without advancing", async () => {
  const oldest = new Date(NOW.getTime() - 20 * 60 * 60 * 1000);
  const deferCursor = vi.fn(
    async (_input: {
      threadId: string;
      userId: string;
      nextAttemptAt: Date;
    }) => {},
  );
  const deps = makeDeps({
    countCallsInWindow: vi.fn(async () => ({ count: 20, oldest })),
    deferCursor,
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "deferred", reason: "daily_cap" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal((deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(deferCursor.mock.calls.length, 1);
  const nextAttemptAt = deferCursor.mock.calls[0]![0].nextAttemptAt as Date;
  assert.equal(nextAttemptAt.getTime(), oldest.getTime() + 24 * 60 * 60 * 1000);
});

test("fromByok memories are kept out of the model input", async () => {
  const extract = vi.fn(
    async (_input: ExtractModelInput) => [] as MemoryOperation[],
  );
  const deps = makeDeps({
    loadMemoryContext: vi.fn(async () => ({
      live: [
        { id: "keep", content: "Prefers dark mode", fromByok: false },
        { id: "drop", content: "secret from a byok chat", fromByok: true },
      ],
      deleted: [{ id: "del", content: "byok deleted", fromByok: true }],
    })),
    extract,
  });
  await runMemoryExtraction("t", deps);
  const input = extract.mock.calls[0]![0];
  assert.deepEqual(input.existingMemories, [
    { id: "keep", content: "Prefers dark mode" },
  ]);
  assert.deepEqual(input.recentlyDeleted, []);
  const serialized = JSON.stringify(input);
  assert.ok(!serialized.includes("secret from a byok chat"));
  assert.ok(!serialized.includes("byok deleted"));
});

test("repeated execution of the same task calls the model only once", async () => {
  let processed = false;
  const extract = vi.fn(async () => []);
  const deps = makeDeps({
    buildBatch: vi.fn(async () => (processed ? null : makeBatch())),
    extract,
    apply: vi.fn(async () => {
      processed = true;
      return okApply;
    }),
  });
  const first = await runMemoryExtraction("t", deps);
  const second = await runMemoryExtraction("t", deps);
  assert.deepEqual(first, { status: "applied" });
  assert.deepEqual(second, { status: "skipped", reason: "no_messages" });
  assert.equal(extract.mock.calls.length, 1);
});

test("a superseded cursor aborts the apply as skipped", async () => {
  const deps = makeDeps({
    apply: vi.fn(async () => ({ ...okApply, advanced: false })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "superseded" });
});

test("a failed model call retries with backoff, then advances after three tries", async () => {
  let attempts = 0;
  const retryCursor = vi.fn(
    async (input: {
      threadId: string;
      userId: string;
      attempts: number;
      nextAttemptAt: Date;
    }) => {
      attempts = input.attempts;
    },
  );
  const advanceCursor = vi.fn(
    async (_input: {
      threadId: string;
      userId: string;
      last: { id: string; createdAt: Date };
      lastErrorCode?: string | null;
    }) => {},
  );
  const deps = makeDeps({
    extract: vi.fn(async () => {
      throw new Error("provider down");
    }),
    readAttempts: vi.fn(async () => attempts),
    retryCursor,
    advanceCursor,
  });

  const first = await runMemoryExtraction("t", deps);
  assert.equal(first.status, "retry");
  const firstNext = retryCursor.mock.calls[0]![0].nextAttemptAt as Date;
  assert.equal(firstNext.getTime(), NOW.getTime() + backoffDelayMs(1));

  const second = await runMemoryExtraction("t", deps);
  assert.equal(second.status, "retry");

  const third = await runMemoryExtraction("t", deps);
  assert.deepEqual(third, { status: "skipped", reason: "model_failed" });

  assert.equal(retryCursor.mock.calls.length, 2);
  assert.equal(advanceCursor.mock.calls.length, 1);
  assert.equal(
    advanceCursor.mock.calls[0]![0].lastErrorCode,
    "Error",
  );
});

test("selectModelInputMemories drops BYOK rows and strips the flag", () => {
  assert.deepEqual(
    selectModelInputMemories([
      { id: "a", content: "x", fromByok: false },
      { id: "b", content: "y", fromByok: true },
    ]),
    [{ id: "a", content: "x" }],
  );
});

test("backoff doubles each attempt", () => {
  assert.equal(backoffDelayMs(1), 5 * 60 * 1000);
  assert.equal(backoffDelayMs(2), 10 * 60 * 1000);
  assert.equal(backoffDelayMs(3), 20 * 60 * 1000);
});
