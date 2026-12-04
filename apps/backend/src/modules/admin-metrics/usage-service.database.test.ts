import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import {
  ADMIN_USAGE_MODEL_LIMIT,
  adminMetricsUsageResponseSchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The usage-and-cost metrics against real PostgreSQL (Issue #828). "Now" is
 * fixed at 2026-03-18 12:00 UTC. Needs a database; runs under
 * vitest.database.config.ts (pnpm test:database).
 */

const NOW = new Date("2026-03-18T12:00:00Z");
const ADMIN = "usage-admin";
const TEAM = "usage-team";
const WORKSPACE = "usage-workspace";

let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
let schema: typeof import("@sourceweft/db");
let service: typeof import("./usage-service");
const saved = {
  databaseUrl: process.env.DATABASE_URL,
  admins: process.env.MARKET_ADMIN_USER_IDS,
};

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("admin_usage");
  process.env.DATABASE_URL = isolated.url;
  process.env.MARKET_ADMIN_USER_IDS = ADMIN;
  schema = await import("@sourceweft/db");
  service = await import("./usage-service");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  restore("DATABASE_URL", saved.databaseUrl);
  restore("MARKET_ADMIN_USER_IDS", saved.admins);
});

beforeEach(async () => {
  await schema.database.query("delete from usage_ledgers");
  await schema.database.query("delete from llm_generations");
  await schema.database.query('delete from "user"');
  await schema.database.query("delete from workspaces");
  await schema.db.insert(schema.workspaces).values({
    id: WORKSPACE,
    organizationId: TEAM,
    name: "Usage",
    slug: WORKSPACE,
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** Noon UTC, `days` days before the fixed now. */
function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * 86_400_000);
}

type Call = Partial<
  typeof import("@sourceweft/db").llmGenerations.$inferInsert
>;

async function call(overrides: Call = {}) {
  const id = randomUUID();
  await schema.db.insert(schema.llmGenerations).values({
    id,
    traceId: id,
    spanId: id,
    teamId: TEAM,
    workspaceId: WORKSPACE,
    userId: "alice",
    operation: "chat.stream",
    provider: "openrouter",
    providerModel: "model-a",
    executionMode: "GLOBAL",
    status: "ok",
    providerCostUsd: "1",
    providerCostStatus: "inline",
    rawCaptureMode: "sdk_metadata",
    startedAt: daysAgo(2),
    ...overrides,
  });
}

async function ledger(
  feature: string,
  delta: number,
  options: {
    eventType?: "consume" | "refund" | "grant" | "adjust";
    unitType?: "credit" | "page";
    at?: Date;
  } = {},
) {
  await schema.db.insert(schema.usageLedgers).values({
    id: randomUUID(),
    teamId: TEAM,
    workspaceId: WORKSPACE,
    actorUserId: "alice",
    feature,
    eventType: options.eventType ?? "consume",
    unitType: options.unitType ?? "credit",
    delta,
    balanceAfter: 0,
    createdAt: options.at ?? daysAgo(2),
  });
}

async function usage(billingMode: "shadow" | "enforced" | null = null) {
  return adminMetricsUsageResponseSchema.parse(
    await service.getAdminUsageMetrics({
      days: 7,
      timeZone: "UTC",
      now: NOW,
      billingMode,
    }),
  );
}

test("an empty deployment is all zeros, with every day present", async () => {
  const result = await usage("shadow");

  assert.deepEqual(result.totals.costUsd, { current: 0, previous: 0 });
  assert.deepEqual(result.totals.failedShare, {
    current: null,
    previous: null,
  });
  assert.equal(result.daily.length, 7);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.users, []);
  assert.deepEqual(result.billing?.credits, {
    total: { current: 0, previous: 0 },
    byFeature: [],
  });
});

test("each provider call is counted once, and only platform keys cost money", async () => {
  await call({ providerCostUsd: "1.5", inputTokens: 100, outputTokens: 20 });
  // The turn's audit summary repeats its calls' cost.
  await call({ rawCaptureMode: "none", providerCostUsd: "1.5" });
  await call({ executionMode: "BYOK", providerCostUsd: "9" });
  // No execution mode recorded: still not the user's key.
  await call({ executionMode: null, providerCostUsd: "0.5" });
  await call({ status: "running", providerCostUsd: "7" });
  await call({ startedAt: daysAgo(9), providerCostUsd: "4" });
  // Outside both periods, and today.
  await call({ startedAt: daysAgo(20), providerCostUsd: "100" });
  await call({ startedAt: NOW, providerCostUsd: "100" });

  const { totals, daily } = await usage();

  assert.deepEqual(totals.costUsd, { current: 2, previous: 4 });
  assert.deepEqual(totals.calls, { current: 2, previous: 1 });
  assert.deepEqual(totals.byokCalls, { current: 1, previous: 0 });
  assert.deepEqual(totals.inputTokens, { current: 100, previous: 0 });
  assert.deepEqual(totals.outputTokens, { current: 20, previous: 0 });
  assert.deepEqual(
    daily.find((day) => day.date === "2026-03-16"),
    { date: "2026-03-16", costUsd: 2, calls: 2, failedCalls: 0 },
  );
});

test("failed calls, missing costs and where a cost came from are told apart", async () => {
  await call({ providerCostUsd: "1", providerCostStatus: "settled" });
  await call({ providerCostUsd: "2", providerCostStatus: "estimated" });
  await call({ providerCostUsd: "3", providerCostStatus: "pending" });
  await call({ providerCostUsd: "4", providerCostStatus: "reconcile_failed" });
  await call({ providerCostUsd: "5", providerCostStatus: null });
  await call({
    status: "error",
    providerCostUsd: null,
    providerCostStatus: "missing",
  });
  await call({ status: "cancelled", providerCostUsd: null });
  // What a stopped stream is really written as.
  await call({
    status: "error",
    errorCode: "CANCELLED",
    providerCostUsd: null,
  });

  const { totals, costBasis } = await usage();

  assert.deepEqual(totals.costUsd.current, 15);
  assert.deepEqual(costBasis, {
    reportedUsd: 1,
    estimatedUsd: 2,
    unconfirmedUsd: 12,
    pendingCalls: 1,
    reconcileFailedCalls: 1,
  });
  assert.equal(totals.missingCostCalls.current, 3);
  // One failure among six ended calls; the cancelled ones are neither.
  assert.equal(totals.failedShare.current, 1 / 6);
  const { daily, operations } = await usage();
  assert.equal(
    daily.reduce((sum, day) => sum + day.failedCalls, 0),
    1,
  );
  assert.equal(operations[0]!.failedShare, 1 / 6);
});

test("calls are grouped by provider, model and operation, costliest first", async () => {
  await call({ providerCostUsd: "1", latencyMs: 100 });
  await call({ providerCostUsd: "1", latencyMs: 300 });
  await call({ status: "error", providerCostUsd: null, latencyMs: 90_000 });
  await call({
    provider: "deepinfra",
    providerModel: "alias-b",
    resolvedProviderModel: "model-b",
    operation: "embeddings.embedBatch",
    providerCostUsd: "5",
  });

  const { models, providers, operations, otherModels } = await usage();

  assert.deepEqual(
    models.map((row) => [row.provider, row.model, row.costUsd]),
    [
      ["deepinfra", "model-b", 5],
      ["openrouter", "model-a", 2],
    ],
  );
  const slow = models[1]!;
  assert.equal(slow.calls, 3);
  assert.equal(slow.failedShare, 1 / 3);
  assert.equal(slow.missingCostCalls, 1);
  // The failed call's wait is not a latency.
  assert.equal(slow.p50LatencyMs, 200);
  assert.equal(slow.p95LatencyMs, 290);
  assert.equal(models[0]!.p50LatencyMs, null);
  assert.deepEqual(
    providers.map((row) => row.provider),
    ["deepinfra", "openrouter"],
  );
  assert.deepEqual(
    operations.map((row) => row.operation),
    ["embeddings.embedBatch", "chat.stream"],
  );
  assert.deepEqual(otherModels, { models: 0, calls: 0, costUsd: 0 });
});

test("models past the limit are added up rather than dropped", async () => {
  for (let index = 0; index < ADMIN_USAGE_MODEL_LIMIT + 2; index++) {
    await call({
      providerModel: `model-${String(index).padStart(2, "0")}`,
      providerCostUsd: String(100 - index),
    });
  }

  const { models, otherModels } = await usage();

  assert.equal(models.length, ADMIN_USAGE_MODEL_LIMIT);
  assert.deepEqual(otherModels, {
    models: 2,
    calls: 2,
    costUsd: 100 - 30 + (100 - 31),
  });
});

test("the heaviest users include administrators and calls with no user", async () => {
  await schema.database.query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, 'Admin', 'admin@example.test', true, now(), now())`,
    [ADMIN],
  );
  await call({ userId: ADMIN, providerCostUsd: "3" });
  await call({ userId: null, providerCostUsd: "2" });
  await call({ userId: "gone", providerCostUsd: "1" });
  await call({ userId: "free", providerCostUsd: "0" });

  const { users, totals } = await usage();

  assert.equal(totals.costUsd.current, 6);
  assert.deepEqual(users, [
    {
      userId: ADMIN,
      name: "Admin",
      email: "admin@example.test",
      calls: 1,
      costUsd: 3,
    },
    { userId: null, name: null, email: null, calls: 1, costUsd: 2 },
    { userId: "gone", name: null, email: null, calls: 1, costUsd: 1 },
  ]);
});

test("metered units are net of refunds and leave grants and reversals out", async () => {
  await ledger("chat", -10);
  await ledger("chat", 3, { eventType: "refund" });
  await ledger("artifact.image", -20);
  await ledger("ingestion", -5, { unitType: "page" });
  await ledger("cycle_grant", 1000, { eventType: "grant" });
  await ledger("payment_refund", -500, { eventType: "adjust" });
  // A refund of last period's charge makes this period negative.
  await ledger("chat.dictation", 2, { eventType: "refund" });
  await ledger("chat", -4, { at: daysAgo(9) });

  const { billing } = await usage("enforced");

  assert.deepEqual(billing, {
    mode: "enforced",
    credits: {
      total: { current: 25, previous: 4 },
      byFeature: [
        { feature: "artifact.image", current: 20, previous: 0 },
        { feature: "chat", current: 7, previous: 4 },
        { feature: "chat.dictation", current: -2, previous: 0 },
      ],
    },
    pages: {
      total: { current: 5, previous: 0 },
      byFeature: [{ feature: "ingestion", current: 5, previous: 0 }],
    },
  });
  assert.equal((await usage(null)).billing, null);
});

test("days are the viewer's own", async () => {
  // 20:00 UTC on the 15th is already the 16th in Shanghai.
  await call({ startedAt: new Date("2026-03-15T20:00:00Z") });

  const result = await service.getAdminUsageMetrics({
    days: 7,
    timeZone: "Asia/Shanghai",
    now: NOW,
    billingMode: null,
  });

  assert.equal(result.daily.find((day) => day.calls === 1)?.date, "2026-03-16");
});
