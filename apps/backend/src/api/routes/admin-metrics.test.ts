import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { createRouteTestApp } from "../../test/hono";

// The admin metrics routes: who may ask, which parameters are taken, and that
// nothing is read for anyone else.
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: true,
  core: vi.fn(),
  users: vi.fn(),
  usage: vi.fn(),
  billing: { available: false, mode: null as string | null },
}));

vi.mock("../../billing-host/bindings", () => ({
  getBillingDeploymentCapabilities: () => ({ billing: mocks.billing }),
}));
vi.mock("../../modules/admin-metrics/usage-service", () => ({
  getAdminUsageMetrics: mocks.usage,
}));

vi.mock("../middleware/auth-session", () => ({
  getSessionUserId: () => "admin_1",
  requireSession: mocks.session,
}));
vi.mock("../../modules/market/admin", () => ({
  isMarketAdmin: () => mocks.admin,
}));
vi.mock("../../modules/admin-metrics/service", () => ({
  getAdminMetricsCore: mocks.core,
  getAdminUserMetrics: mocks.users,
}));
vi.mock("../../modules/skills/market/admin-list", () => ({}));
vi.mock("../../modules/skills/market/auto-list", () => ({}));
vi.mock("../../modules/skills/market/events", () => ({}));
vi.mock("../../modules/skills/market/listing", () => ({}));
vi.mock("../../modules/skills/market/standing", () => ({}));

import { registerAdminMetricsRoutes } from "./admin-metrics";

const createTestApp = () => createRouteTestApp(registerAdminMetricsRoutes);

const compared = { current: 1, previous: 0 };
const empty = { current: null, previous: null };
const core = {
  range: { days: 30, timeZone: "UTC", from: "2026-02-16", to: "2026-03-17" },
  core: {
    dau: compared,
    wau: compared,
    mau: compared,
    stickiness: empty,
    longTerm: compared,
    signups: compared,
    verifiedSignups: 1,
    newConversations: compared,
    multiTurnConversations: compared,
    multiTurnShare: empty,
  },
};

const noUsage = { current: 0, previous: 0 };
const usage = {
  range: core.range,
  totals: {
    costUsd: noUsage,
    calls: noUsage,
    failedShare: empty,
    missingCostCalls: noUsage,
    inputTokens: noUsage,
    outputTokens: noUsage,
    byokCalls: noUsage,
  },
  costBasis: {
    reportedUsd: 0,
    estimatedUsd: 0,
    unconfirmedUsd: 0,
    pendingCalls: 0,
    reconcileFailedCalls: 0,
  },
  daily: [],
  providers: [],
  models: [],
  otherModels: { models: 0, calls: 0, costUsd: 0 },
  operations: [],
  users: [],
  billing: null,
};

beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({ user: { id: "admin_1" } });
  mocks.admin = true;
  mocks.core.mockReset().mockResolvedValue(core);
  mocks.users.mockReset();
  mocks.usage.mockReset().mockResolvedValue(usage);
  mocks.billing = { available: false, mode: null };
});

test("an admin gets the headline numbers, uncached, with 30 days of UTC by default", async () => {
  const response = await createTestApp().request("/v1/admin/metrics/core");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), core);
  assert.deepEqual(mocks.core.mock.calls[0]![0], {
    days: 30,
    timeZone: "UTC",
  });
});

test("the range and the viewer's time zone are passed on", async () => {
  await createTestApp().request(
    "/v1/admin/metrics/core?days=7&timeZone=Asia/Shanghai",
  );

  assert.deepEqual(mocks.core.mock.calls[0]![0], {
    days: 7,
    timeZone: "Asia/Shanghai",
  });
});

test("an unknown range or time zone, or a bare offset, is refused", async () => {
  for (const query of [
    "days=14",
    "timeZone=Mars/Base",
    `timeZone=${encodeURIComponent("+08:00")}`,
  ]) {
    for (const path of ["core", "users", "usage"]) {
      const response = await createTestApp().request(
        `/v1/admin/metrics/${path}?${query}`,
      );
      assert.equal(response.status, 400, `${path}?${query}`);
    }
  }
  assert.equal(mocks.core.mock.calls.length, 0);
  assert.equal(mocks.users.mock.calls.length, 0);
  assert.equal(mocks.usage.mock.calls.length, 0);
});

test("signed out is 401 and a non-admin is 403, before anything is read", async () => {
  for (const path of ["core", "users", "usage"]) {
    const url = `/v1/admin/metrics/${path}?days=bad`;
    mocks.session.mockResolvedValue(null);
    assert.equal((await createTestApp().request(url)).status, 401);

    mocks.session.mockResolvedValue({ user: { id: "user_1" } });
    mocks.admin = false;
    assert.equal((await createTestApp().request(url)).status, 403);
    mocks.admin = true;
  }
  assert.equal(mocks.core.mock.calls.length, 0);
  assert.equal(mocks.users.mock.calls.length, 0);
  assert.equal(mocks.usage.mock.calls.length, 0);
});

test("usage is metered only where billing records it", async () => {
  for (const [billing, billingMode] of [
    [{ available: false, mode: null }, null],
    [{ available: true, mode: "disabled" }, null],
    [{ available: true, mode: "shadow" }, "shadow"],
    [{ available: true, mode: "enforced" }, "enforced"],
  ] as const) {
    mocks.billing = { ...billing };
    const response = await createTestApp().request("/v1/admin/metrics/usage");

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(mocks.usage.mock.lastCall![0], {
      days: 30,
      timeZone: "UTC",
      billingMode,
    });
  }
});
