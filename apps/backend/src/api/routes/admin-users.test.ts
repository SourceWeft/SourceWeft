import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { createRouteTestApp } from "../../test/hono";

// The admin's registered users: who may ask, what reaches the repository, and
// how its answers become HTTP statuses.
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: true,
  billingAvailable: true,
  list: vi.fn(),
  get: vi.fn(),
  InvalidCursorError: class InvalidAdminUserCursorError extends Error {},
}));

vi.mock("../middleware/auth-session", () => ({
  getSessionUserId: () => "admin_1",
  requireSession: mocks.session,
}));
vi.mock("../../modules/market/admin", () => ({
  isMarketAdmin: () => mocks.admin,
}));
vi.mock("../../modules/admin-users/repository", () => ({
  listUsersForAdmin: mocks.list,
  getUserForAdmin: mocks.get,
  InvalidAdminUserCursorError: mocks.InvalidCursorError,
}));
vi.mock("../../billing-host/bindings", () => ({
  getBillingDeploymentCapabilities: () => ({
    billing: { available: mocks.billingAvailable },
  }),
}));
vi.mock("../../modules/skills/market/auto-list", () => ({}));
vi.mock("../../modules/skills/market/reports", () => ({}));
vi.mock("../../modules/skills/market/admin-list", () => ({}));
vi.mock("../../modules/skills/market/events", () => ({}));
vi.mock("../../modules/skills/market/listing", () => ({}));
vi.mock("../../modules/skills/market/standing", () => ({}));

import { registerAdminUserRoutes } from "./admin-users";

const createTestApp = () => createRouteTestApp(registerAdminUserRoutes);

const user = {
  id: "user_1",
  email: "ann@example.com",
  name: "Ann",
  username: null,
  emailVerified: true,
  createdAt: "2026-01-02T03:04:05.000Z",
  isAdmin: false,
  suspended: false,
};

const detail = {
  user,
  signInMethods: ["credential"],
  lastSeenAt: null,
  teams: [],
  billing: null,
  suspension: null,
};

beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({ user: { id: "admin_1" } });
  mocks.admin = true;
  mocks.billingAvailable = true;
  mocks.list.mockReset().mockResolvedValue({ items: [user], nextCursor: "c2" });
  mocks.get.mockReset().mockResolvedValue(detail);
});

test("signed out is 401 and a non-admin is 403, before anything is read", async () => {
  for (const path of ["/v1/admin/users", "/v1/admin/users/user_1"]) {
    mocks.session.mockResolvedValue(null);
    mocks.admin = true;
    assert.equal((await createTestApp().request(path)).status, 401);

    mocks.session.mockResolvedValue({ user: { id: "user_1" } });
    mocks.admin = false;
    assert.equal((await createTestApp().request(path)).status, 403);
  }
  assert.equal(mocks.list.mock.calls.length, 0);
  assert.equal(mocks.get.mock.calls.length, 0);
});

test("an admin lists users, uncached, with query and cursor passed through", async () => {
  const response = await createTestApp().request(
    "/v1/admin/users?query=ann&cursor=c1&limit=100000",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    items: [user],
    nextCursor: "c2",
  });
  // Strict equality: a caller-chosen limit never reaches the repository.
  assert.deepStrictEqual(mocks.list.mock.calls, [
    [{ query: "ann", cursor: "c1" }],
  ]);
});

test("an admin reads one user, uncached", async () => {
  const response = await createTestApp().request("/v1/admin/users/user_1");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), detail);
});

test("a broken cursor and an over-long query are 400", async () => {
  mocks.list.mockRejectedValue(new mocks.InvalidCursorError("bad cursor"));
  assert.equal(
    (await createTestApp().request("/v1/admin/users?cursor=nope")).status,
    400,
  );

  mocks.list.mockClear();
  assert.equal(
    (await createTestApp().request(`/v1/admin/users?query=${"a".repeat(201)}`))
      .status,
    400,
  );
  assert.equal(mocks.list.mock.calls.length, 0);
});

test("any other repository failure is not reported as the caller's mistake", async () => {
  mocks.list.mockRejectedValue(new Error("database down"));
  assert.equal((await createTestApp().request("/v1/admin/users")).status, 500);
});

test("an unknown user is 404", async () => {
  mocks.get.mockResolvedValue(null);
  assert.equal(
    (await createTestApp().request("/v1/admin/users/nobody")).status,
    404,
  );
});

test("billing availability decides includeBilling", async () => {
  await createTestApp().request("/v1/admin/users/user_1");
  mocks.billingAvailable = false;
  await createTestApp().request("/v1/admin/users/user_1");
  assert.deepStrictEqual(mocks.get.mock.calls, [
    ["user_1", { includeBilling: true }],
    ["user_1", { includeBilling: false }],
  ]);
});
