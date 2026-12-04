import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";
import {
  type BatchMessage,
  buildExtractionBatch,
  type ExtractionBatch,
} from "./input";
import type { ApplyResult } from "./apply";
import {
  backoffDelayMs,
  type ExtractModelInput,
  type RunMemoryExtractionDeps,
  runMemoryExtraction,
  selectModelInputMemories,
  toValidDate,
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
    foreignAuthor: false,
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
    readCursorState: vi.fn(async () => null),
    buildBatch: vi.fn(async () => makeBatch()),
    checkEligibility: vi.fn(async () => ({ ok: true }) as const),
    isUserSuspended: vi.fn(async () => false),
    isAutoExtractEnabled: vi.fn(async () => true),
    reserveDailyCall: vi.fn(async () => ({ allowed: true, oldest: null })),
    loadMemoryContext: vi.fn(async () => ({
      live: [],
      everywhere: [],
      deleted: [],
    })),
    extract: vi.fn(async () => []),
    apply: vi.fn(async () => okApply),
    advanceCursor: vi.fn(async () => {}),
    deferCursor: vi.fn(async () => {}),
    retryCursor: vi.fn(async () => {}),
    ...overrides,
  };
}

test("no profile means extraction is off and the cursor is untouched", async () => {
  const deps = makeDeps({ resolveProfile: vi.fn(async () => null) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, {
    status: "skipped",
    reason: "profile_unavailable",
  });
  assert.equal(
    (deps.buildBatch as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  // Parked for ten minutes so the sweep does not re-queue it every tick.
  assert.deepEqual(
    (deps.deferCursor as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
    {
      threadId: "t",
      userId: "user",
      nextAttemptAt: new Date(NOW.getTime() + 10 * 60_000),
    },
  );
});

test("an empty batch parks the thread for ten minutes without moving the cursor", async () => {
  const deps = makeDeps({ buildBatch: vi.fn(async () => null) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "no_messages" });
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.deepEqual(
    (deps.deferCursor as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
    {
      threadId: "t",
      userId: "user",
      nextAttemptAt: new Date(NOW.getTime() + 10 * 60_000),
    },
  );
});

test("the happy path calls the model once and applies, regardless of credits", async () => {
  // Covered mode runs even for a member with no credits: there is no credit
  // gate in the run loop at all. The call is reserved (counted + recorded)
  // atomically before the model is reached.
  const deps = makeDeps();
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "applied" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 1);
  assert.equal(
    (deps.reserveDailyCall as ReturnType<typeof vi.fn>).mock.calls.length,
    1,
  );
  assert.equal((deps.apply as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("a not-yet-due backoff defers without touching the batch", async () => {
  const deps = makeDeps({
    readCursorState: vi.fn(async () => ({
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
    })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "deferred", reason: "not_due" });
  assert.equal(
    (deps.buildBatch as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
});

test("a due backoff (nextAttemptAt in the past) proceeds", async () => {
  const deps = makeDeps({
    readCursorState: vi.fn(async () => ({
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() - 60_000),
    })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "applied" });
});

test("an ineligible chat is skipped and the cursor advances", async () => {
  const deps = makeDeps({
    checkEligibility: vi.fn(
      async () => ({ ok: false, reason: "shared" }) as const,
    ),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "shared" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    1,
  );
});

test("a suspended account is skipped without a model call", async () => {
  const deps = makeDeps({ isUserSuspended: vi.fn(async () => true) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "suspended" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    1,
  );
});

test("auto-extract off is skipped and advanced", async () => {
  const deps = makeDeps({ isAutoExtractEnabled: vi.fn(async () => false) });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "auto_extract_off" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
});

test("a BYOK batch is never sent to the platform model or reserved", async () => {
  const deps = makeDeps({
    buildBatch: vi.fn(async () => makeBatch({ byok: true })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "byok" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(
    (deps.reserveDailyCall as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    1,
  );
});

test("a foreign-authored batch is skipped and advanced, never sent or reserved", async () => {
  const deps = makeDeps({
    buildBatch: vi.fn(async () => makeBatch({ foreignAuthor: true })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "foreign_author" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(
    (deps.reserveDailyCall as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    1,
  );
});

test("a throw before the batch is built backs off instead of leaving the cursor untouched", async () => {
  const { deps, retryCursor } = failureDeps({
    buildBatch: vi.fn(async () => {
      throw new Error("db read failed");
    }),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.equal(result.status, "retry");
  assert.equal(retryCursor.mock.calls.length, 1);
});

test("loadMemoryContext throwing does not reserve a call", async () => {
  // The reservation now happens right before the model call, so a throw loading
  // context cannot burn a day's cap without a call being made.
  const deps = makeDeps({
    loadMemoryContext: vi.fn(async () => {
      throw new Error("context read failed");
    }),
    readCursorState: vi.fn(async () => ({ attempts: 0, nextAttemptAt: null })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.equal(result.status, "retry");
  assert.equal(
    (deps.reserveDailyCall as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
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
    reserveDailyCall: vi.fn(async () => ({ allowed: false, oldest })),
    deferCursor,
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "deferred", reason: "daily_cap" });
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  assert.equal(
    (deps.advanceCursor as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
  assert.equal(deferCursor.mock.calls.length, 1);
  const nextAttemptAt = deferCursor.mock.calls[0]![0].nextAttemptAt as Date;
  assert.equal(nextAttemptAt.getTime(), oldest.getTime() + 24 * 60 * 60 * 1000);
});

test("a string `oldest` from the driver still defers to a valid date", async () => {
  // node-postgres can hand back `min(timestamptz)` as a string; the run must
  // not throw computing the defer time.
  const oldestIso = new Date(NOW.getTime() - 20 * 60 * 60 * 1000).toISOString();
  const deferCursor = vi.fn(
    async (_input: {
      threadId: string;
      userId: string;
      nextAttemptAt: Date;
    }) => {},
  );
  const deps = makeDeps({
    reserveDailyCall: vi.fn(async () => ({
      allowed: false,
      oldest: oldestIso as unknown as Date,
    })),
    deferCursor,
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "deferred", reason: "daily_cap" });
  const nextAttemptAt = deferCursor.mock.calls[0]![0].nextAttemptAt;
  assert.ok(!Number.isNaN(nextAttemptAt.getTime()));
  assert.equal(
    nextAttemptAt.getTime(),
    Date.parse(oldestIso) + 24 * 60 * 60 * 1000,
  );
});

test("toValidDate accepts a Date or string and rejects an invalid value", () => {
  const date = new Date("2026-06-01T00:00:00.000Z");
  assert.equal(toValidDate(date)!.getTime(), date.getTime());
  assert.equal(
    toValidDate("2026-06-01T00:00:00.000Z")!.getTime(),
    date.getTime(),
  );
  assert.equal(toValidDate(null), null);
  assert.equal(toValidDate("not a date"), null);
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
      everywhere: [
        { id: "all", content: "Uses pnpm", fromByok: false },
        { id: "all-byok", content: "byok everywhere", fromByok: true },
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
  assert.deepEqual(input.everywhereMemories, [
    { id: "all", content: "Uses pnpm" },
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

function failureDeps(fail: Partial<RunMemoryExtractionDeps>): {
  deps: RunMemoryExtractionDeps;
  retryCursor: ReturnType<typeof vi.fn>;
  advanceCursor: ReturnType<typeof vi.fn>;
} {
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
    readCursorState: vi.fn(async () => ({ attempts, nextAttemptAt: null })),
    retryCursor,
    advanceCursor,
    ...fail,
  });
  return { deps, retryCursor, advanceCursor };
}

test("a failed model call retries with backoff, then advances after three tries", async () => {
  const { deps, retryCursor, advanceCursor } = failureDeps({
    extract: vi.fn(async () => {
      throw new Error("provider down");
    }),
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
  assert.equal(advanceCursor.mock.calls[0]![0].lastErrorCode, "Error");
});

test("a throwing apply transaction goes through the same retry/backoff path", async () => {
  const { deps, retryCursor } = failureDeps({
    apply: vi.fn(async () => {
      throw new Error("deadlock");
    }),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.equal(result.status, "retry");
  assert.equal(retryCursor.mock.calls.length, 1);
  // The model WAS reached, but the write failed, so this counts as an attempt.
  assert.equal((deps.extract as ReturnType<typeof vi.fn>).mock.calls.length, 1);
});

test("toErrorCode prefers a fixed-token gateway code, else the error name", async () => {
  const { deps, advanceCursor } = failureDeps({
    extract: vi.fn(async () => {
      throw Object.assign(new Error("boom: secret chat text"), {
        code: "CONFIGURATION",
      });
    }),
    readCursorState: vi.fn(async () => ({ attempts: 2, nextAttemptAt: null })),
  });
  const result = await runMemoryExtraction("t", deps);
  assert.deepEqual(result, { status: "skipped", reason: "model_failed" });
  // The code is the fixed token, never the message text.
  assert.equal(advanceCursor.mock.calls[0]![0].lastErrorCode, "CONFIGURATION");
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

// --- end to end: raw messages through run() to the actual model input ---

function rawMessage(
  over: Partial<BatchMessage> & Pick<BatchMessage, "id" | "role">,
): BatchMessage {
  return {
    parentMessageId: null,
    content: "",
    createdBy: "user",
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, 0)).toISOString(),
    metadata: {},
    ...over,
  };
}

function runFromMessages(
  messages: BatchMessage[],
  extract: RunMemoryExtractionDeps["extract"],
) {
  return runMemoryExtraction(
    "t",
    makeDeps({
      buildBatch: (threadId) =>
        buildExtractionBatch(threadId, {
          loadMessages: async () => messages,
          loadMemoryExtractAfter: async () => null,
          loadCursor: async () => null,
          loadActiveAssistantMessageId: async () => null,
          loadThreadOwnerId: async () => "user",
        }),
      extract,
    }),
  );
}

test("end to end: a GLOBAL conversation reaches the model without tool content", async () => {
  const extract = vi.fn(
    async (_input: ExtractModelInput) => [] as MemoryOperation[],
  );
  await runFromMessages(
    [
      rawMessage({
        id: "u1",
        role: "user",
        content: "I deploy to Fly.io",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 1)).toISOString(),
        metadata: { llmExecutionMode: "GLOBAL" },
      }),
      rawMessage({
        id: "t1",
        role: "tool",
        content: "SECRET_TOOL_RESULT rows=42",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 2)).toISOString(),
      }),
      rawMessage({
        id: "a1",
        role: "assistant",
        content: "Noted, Fly.io it is.",
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 3)).toISOString(),
      }),
    ],
    extract,
  );
  assert.equal(extract.mock.calls.length, 1);
  const input = extract.mock.calls[0]![0];
  assert.deepEqual(
    input.userMessages.map((m) => m.text),
    ["I deploy to Fly.io"],
  );
  assert.ok(!JSON.stringify(input).includes("SECRET_TOOL_RESULT"));
});

test("end to end: a BYOK turn in raw messages is never sent", async () => {
  const extract = vi.fn(async () => [] as MemoryOperation[]);
  const result = await runFromMessages(
    [
      rawMessage({
        id: "u1",
        role: "user",
        content: "byok fact",
        metadata: { llmExecutionMode: "BYOK" },
      }),
    ],
    extract,
  );
  assert.deepEqual(result, { status: "skipped", reason: "byok" });
  assert.equal(extract.mock.calls.length, 0);
});

test("end to end: a user turn with no marker is treated as BYOK", async () => {
  const extract = vi.fn(async () => [] as MemoryOperation[]);
  const result = await runFromMessages(
    [
      rawMessage({
        id: "u1",
        role: "user",
        content: "unmarked fact",
        metadata: {},
      }),
    ],
    extract,
  );
  assert.deepEqual(result, { status: "skipped", reason: "byok" });
  assert.equal(extract.mock.calls.length, 0);
});
