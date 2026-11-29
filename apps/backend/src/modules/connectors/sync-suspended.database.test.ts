import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, test, vi } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";
import { OWNER, item, makeSetup } from "./sync-test-support";

/**
 * Issue #783: a connector whose owner is suspended has no one to bill, so its
 * sync is blocked (CONNECTOR_BILLING_OWNER_UNAVAILABLE) rather than billed to
 * anyone else, and a quota resume stays paused — both through the REAL
 * `resolveConnectorBillingActor`, which reads `user_suspensions`. The block is
 * healthy, so the connector recovers on the next run once the owner is restored.
 *
 * Billing-host bindings are mocked so the actor resolver is deterministic: a
 * suspended owner returns null whatever the billing mode, and a billable owner
 * without commercial billing is the owner themselves.
 */

vi.mock("../../billing-host/bindings", () => ({
  billingRuntime: {},
  getBillingDeploymentCapabilities: () => ({ billing: { available: false } }),
}));

let schema: typeof import("@sourceweft/db");
let connectorRuntime: typeof import("./index");
let syncRunRepo: typeof import("./repository/sync-run");
let indexing: typeof import("../sources/indexing-service");
let resolveConnectorBillingActor: typeof import("./sync-orchestrator").resolveConnectorBillingActor;
let setup: ReturnType<typeof makeSetup>;
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const originalUrl = process.env.DATABASE_URL;

async function suspend(userId: string) {
  await schema.database.query(
    `insert into user_suspensions (user_id, reason, suspended_by)
     values ($1, $2, $3) on conflict do nothing`,
    [userId, "test", "admin"],
  );
}
async function restore(userId: string) {
  await schema.database.query(`delete from user_suspensions where user_id = $1`, [
    userId,
  ]);
}

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("connector_suspended");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  connectorRuntime = await import("./index");
  syncRunRepo = await import("./repository/sync-run");
  indexing = await import("../sources/indexing-service");
  resolveConnectorBillingActor = (await import("./sync-orchestrator"))
    .resolveConnectorBillingActor;
  setup = makeSetup({ schema, connectorRuntime, syncRunRepo, indexing });
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await restore(OWNER);
});

test("a team connector owned by a suspended member is blocked, and syncs again after restore", async () => {
  const t = await setup({ pagesOf: [[item("a")]] });
  // Drive the real actor resolver (the fixture's default is a stub).
  t.resolveActor.mockImplementation(resolveConnectorBillingActor as never);

  await suspend(OWNER);
  const blocked = await t.sync();
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.errorCode, "CONNECTOR_BILLING_OWNER_UNAVAILABLE");
  // Blocked before any provider traffic or billing.
  assert.equal(t.fake.discoverPages.mock.calls.length, 0);
  assert.equal(t.index.calls.length, 0);
  // The block is healthy — the connector is not failed — so it recovers.
  const blockedConnector = await t.connectorRow();
  assert.equal(blockedConnector.status, "active");
  assert.equal(blockedConnector.lastError, null);

  await restore(OWNER);
  const resumed = await t.sync();
  assert.equal(resumed.status, "succeeded");
  assert.equal(resumed.indexedCount, 1);
  assert.deepEqual(
    t.index.calls.map((call) => call.userId),
    [OWNER],
  );
});

test("a quota resume stays paused while the owner is suspended and resumes after restore", async () => {
  const t = await setup({ pagesOf: [[item("a")]], billing: { available: 0 } });
  t.resolveActor.mockImplementation(resolveConnectorBillingActor as never);

  // Out of pages (owner billable): the run is blocked on the quota.
  const blocked = await t.sync();
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.errorCode, "PAGES_LIMIT_EXCEEDED");

  // Now suspend the owner: a quota-resume check does no work.
  await suspend(OWNER);
  t.billing.pages.available = 10;
  const repo = await import("./repository/connector");
  const enqueue = vi.fn(async () => ({ id: "job" }));
  const whileSuspended = await t.orchestrator.enqueueQuotaResumeRun({
    connector: (await repo.findSourceConnectorRecord(t))!,
    enqueue,
  });
  assert.equal(whileSuspended.queued, false);
  assert.equal(enqueue.mock.calls.length, 0);

  // Restored: the same quota-resume now queues a backfill run.
  await restore(OWNER);
  const afterRestore = await t.orchestrator.enqueueQuotaResumeRun({
    connector: (await repo.findSourceConnectorRecord(t))!,
    enqueue,
  });
  assert.equal(afterRestore.queued, true);
  assert.equal(enqueue.mock.calls.length, 1);
});
