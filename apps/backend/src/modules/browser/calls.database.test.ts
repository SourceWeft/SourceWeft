import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { BrowserAction } from "@sourceweft/contracts/browser";
import { afterAll, beforeAll, test, vi } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The browser call state machine against a real database (and an in-memory
 * Redis, since result bodies never touch Postgres). Run in the database lane
 * (`pnpm test:database`); it is skipped in the unit lane. It was NOT run for
 * this change — no database was available — so it is written to the repo's
 * isolated-database pattern and verified only by the type checker.
 */

const redis = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock("../../shared/queue", () => ({
  jobsRedisClient: async () => ({
    set: async (key: string, value: string) => {
      redis.store.set(key, value);
      return "OK";
    },
    eval: async (_script: string, _count: number, key: string) => {
      const value = redis.store.get(key) ?? null;
      redis.store.delete(key);
      return value;
    },
    publish: async () => 0,
  }),
}));

let schema: typeof import("@sourceweft/db");
let calls: typeof import("./calls");
let pairing: typeof import("./pairing");
let suspension: typeof import("../user-suspension/store");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const original = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("browser_calls");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  calls = await import("./calls");
  pairing = await import("./pairing");
  suspension = await import("../user-suspension/store");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  if (isolated) await isolated.close();
  if (original === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original;
});

async function onlineDevice(userId: string) {
  const id = randomUUID();
  await schema.db.insert(schema.browserDevices).values({
    id,
    userId,
    name: "Chrome",
    tokenHash: randomUUID(),
    connectionId: "conn",
    heartbeatAt: new Date(),
  });
  return id;
}

async function thread(userId: string) {
  const teamId = randomUUID();
  const workspaceId = randomUUID();
  const threadId = randomUUID();
  await schema.database.query(
    'insert into organization (id, name, slug, "createdAt") values ($1, $1, $1, now())',
    [teamId],
  );
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Browser",
    slug: workspaceId,
  });
  await schema.db
    .insert(schema.threads)
    .values({ id: threadId, teamId, workspaceId, title: "Browser" });
  void userId;
  return threadId;
}

const rowOf = async (id: string) =>
  schema.db.query.browserInvocations.findFirst({
    where: eq(schema.browserInvocations.id, id),
  });

function callInput(deviceId: string, userId: string, threadId: string) {
  return {
    deviceId,
    userId,
    threadId,
    runId: "run",
    id: `${randomUUID()}:call`,
    action: "tabs" as const,
    args: {},
  };
}

/**
 * Seed an invocation the way a real dispatch would, with the canonical args
 * hash. Seeding a fabricated hash would make a later `browserCall` with the
 * same args detect a false conflict before the behaviour under test runs.
 */
async function seedInvocation(row: {
  id: string;
  deviceId: string;
  userId: string;
  threadId: string;
  action: BrowserAction;
  args: Record<string, unknown>;
  status?: "pending" | "accepted";
}) {
  await schema.db.insert(schema.browserInvocations).values({
    id: row.id,
    deviceId: row.deviceId,
    userId: row.userId,
    threadId: row.threadId,
    runId: "run",
    action: row.action,
    args: row.args,
    argsHash: calls.hashBrowserArgs(row.args),
    status: row.status,
    deadline: new Date(Date.now() + 180_000),
  });
}

test("one id dispatched twice makes one row, and the second read is RESULT_UNAVAILABLE", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  const input = callInput(deviceId, userId, threadId);

  // A settler plays the gateway: once the row exists, deliver a success.
  const settle = (async () => {
    for (let i = 0; i < 100; i += 1) {
      if (await rowOf(input.id)) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await calls.recordBrowserResult(
      { deviceId, userId },
      { type: "result", id: input.id, ok: true, result: { tabs: [] } },
    );
  })();

  const [a, b] = await Promise.allSettled([
    calls.browserCall(input),
    calls.browserCall(input),
    settle,
  ]);

  const rows = await schema.db
    .select()
    .from(schema.browserInvocations)
    .where(eq(schema.browserInvocations.id, input.id));
  assert.equal(rows.length, 1);

  const outcomes = [a, b];
  const ok = outcomes.find((o) => o.status === "fulfilled");
  const unavailable = outcomes.find((o) => o.status === "rejected");
  assert.deepEqual((ok as PromiseFulfilledResult<unknown>).value, { tabs: [] });
  assert.equal(
    (unavailable as PromiseRejectedResult).reason.code,
    "RESULT_UNAVAILABLE",
  );
});

test("a reused id with different args is a conflict", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  const id = `${randomUUID()}:call`;

  // A prior call already holds the id with its own args (real hash), so the
  // conflict below is detected by comparing args, not by a fabricated hash.
  await seedInvocation({
    id,
    deviceId,
    userId,
    threadId,
    action: "navigate",
    args: { url: "https://a.example/" },
  });

  await assert.rejects(
    calls.browserCall({
      deviceId,
      userId,
      threadId,
      runId: "run",
      id,
      action: "navigate",
      args: { url: "https://b.example/" },
    }),
    { statusCode: 409, code: "BROWSER_CALL_CONFLICT" },
  );
});

test("a suspended owner cannot place a call", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  await suspension.suspensionRecord({
    actorUserId: "admin",
    targetUserId: userId,
    reason: "test",
  });
  await assert.rejects(
    calls.browserCall(callInput(deviceId, userId, threadId)),
    { code: "NOT_ALLOWED" },
  );
});

test("an offline device is refused", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  await schema.db
    .update(schema.browserDevices)
    .set({ connectionId: null, heartbeatAt: null })
    .where(eq(schema.browserDevices.id, deviceId));
  await assert.rejects(
    calls.browserCall(callInput(deviceId, userId, threadId)),
    { code: "BROWSER_OFFLINE" },
  );
});

test("revocation settles open calls: pending to cancelled, accepted to outcome_unknown, args cleared", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  const pending = `${randomUUID()}:pending`;
  const accepted = `${randomUUID()}:accepted`;
  for (const [id, status] of [
    [pending, "pending"],
    [accepted, "accepted"],
  ] as const) {
    await seedInvocation({
      id,
      deviceId,
      userId,
      threadId,
      action: "read",
      args: { tabId: 1, page: 1 },
      status,
    });
  }

  await pairing.revokeBrowserDevice(userId, deviceId);

  const pendingRow = await rowOf(pending);
  const acceptedRow = await rowOf(accepted);
  assert.equal(pendingRow?.status, "cancelled");
  assert.equal(pendingRow?.errorCode, "CANCELLED");
  assert.equal(pendingRow?.args, null);
  assert.equal(acceptedRow?.status, "outcome_unknown");
  assert.equal(acceptedRow?.errorCode, "OUTCOME_UNKNOWN");
  assert.equal(acceptedRow?.args, null);

  const [device] = await schema.db
    .select()
    .from(schema.browserDevices)
    .where(eq(schema.browserDevices.id, deviceId));
  assert.ok(device?.revokedAt);
  assert.equal(device?.connectionId, null);
});

test("a settled success keeps no body in the row and nulls its args", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  const id = `${randomUUID()}:call`;
  await seedInvocation({
    id,
    deviceId,
    userId,
    threadId,
    action: "read",
    args: { tabId: 1, page: 1 },
    status: "accepted",
  });

  await calls.recordBrowserResult(
    { deviceId, userId },
    { type: "result", id, ok: true, result: { content: "secret page text" } },
  );

  const row = await rowOf(id);
  assert.equal(row?.status, "succeeded");
  assert.equal(row?.args, null);
  // The row has no column that could hold the body; the body lives only in the
  // one-time Redis key.
  assert.equal(
    Object.keys(row ?? {}).some((k) => /result|content|body/i.test(k)),
    false,
  );

  // First read gets the body from the one-time Redis key; the row stays
  // `succeeded` but the body is gone, so a second read is unavailable.
  const read = () =>
    calls.browserCall({
      deviceId,
      userId,
      threadId,
      runId: "run",
      id,
      action: "read",
      args: { tabId: 1, page: 1 },
    });
  assert.deepEqual(await read(), { content: "secret page text" });
  await assert.rejects(read(), { code: "RESULT_UNAVAILABLE" });
});

test("abort brings the deadline forward so the gateway cancels the call", async () => {
  const userId = randomUUID();
  const deviceId = await onlineDevice(userId);
  const threadId = await thread(userId);
  const id = `${randomUUID()}:call`;
  await seedInvocation({
    id,
    deviceId,
    userId,
    threadId,
    action: "read",
    args: { tabId: 1, page: 1 },
    status: "accepted",
  });

  const controller = new AbortController();
  const call = calls.browserCall({
    deviceId,
    userId,
    threadId,
    runId: "run",
    id,
    action: "read",
    args: { tabId: 1, page: 1 },
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(call, { code: "CANCELLED" });

  const row = await rowOf(id);
  // Still awaiting the extension, but the deadline is now in the past, so the
  // dispatch loop will send `cancel` and settle it to outcome_unknown.
  assert.ok(row && row.deadline.getTime() <= Date.now());
});
