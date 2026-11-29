import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { createRouteTestApp } from "../../test/hono";

// The admin's registered users: who may ask, what reaches the repository, and
// how its answers become HTTP statuses.
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: true,
  // When set, decides admin status per user id (actor vs. target); otherwise
  // every id follows the single `admin` flag.
  isAdmin: null as null | ((id: string) => boolean),
  billingAvailable: true,
  list: vi.fn(),
  get: vi.fn(),
  suspend: vi.fn(),
  unsuspend: vi.fn(),
  InvalidCursorError: class InvalidAdminUserCursorError extends Error {},
}));

vi.mock("../middleware/auth-session", () => ({
  getSessionUserId: () => "admin_1",
  requireSession: mocks.session,
}));
vi.mock("../../modules/market/admin", () => ({
  isMarketAdmin: (id: string) =>
    mocks.isAdmin ? mocks.isAdmin(id) : mocks.admin,
}));
vi.mock("../../modules/user-suspension/service", () => ({
  suspendUser: mocks.suspend,
  unsuspendUser: mocks.unsuspend,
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
  mocks.isAdmin = null;
  mocks.billingAvailable = true;
  mocks.list.mockReset().mockResolvedValue({ items: [user], nextCursor: "c2" });
  mocks.get.mockReset().mockResolvedValue(detail);
  mocks.suspend.mockReset().mockResolvedValue(undefined);
  mocks.unsuspend.mockReset().mockResolvedValue(undefined);
});

const suspensionPath = "/v1/admin/users/user_1/suspension";

const suspendReq = (path: string, method: "POST" | "DELETE", body?: unknown) =>
  createTestApp().request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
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

test("suspend and unsuspend are 401 signed out and 403 for a non-admin", async () => {
  for (const method of ["POST", "DELETE"] as const) {
    mocks.session.mockResolvedValue(null);
    mocks.admin = true;
    assert.equal(
      (await suspendReq(suspensionPath, method, { reason: "spam" })).status,
      401,
    );

    mocks.session.mockResolvedValue({ user: { id: "user_1" } });
    mocks.admin = false;
    assert.equal(
      (await suspendReq(suspensionPath, method, { reason: "spam" })).status,
      403,
    );
  }
  assert.equal(mocks.suspend.mock.calls.length, 0);
  assert.equal(mocks.unsuspend.mock.calls.length, 0);
});

test("suspending an admin or oneself is 409 and skips the service", async () => {
  // admin_1 is the acting admin; admin_2 is another admin.
  mocks.isAdmin = (id) => id === "admin_1" || id === "admin_2";
  for (const targetId of ["admin_1", "admin_2"]) {
    const response = await suspendReq(
      `/v1/admin/users/${targetId}/suspension`,
      "POST",
      { reason: "spam" },
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "ADMIN_USER_PROTECTED");
  }
  assert.equal(mocks.suspend.mock.calls.length, 0);
  assert.equal(mocks.get.mock.calls.length, 0);
});

test("restoring an admin is allowed, so a user suspended before joining the admin list can be restored (#783)", async () => {
  // The suspend guard never blocks restore: an admin may still be unsuspended.
  mocks.isAdmin = (id) => id === "admin_1" || id === "admin_2";
  const response = await suspendReq(
    "/v1/admin/users/admin_2/suspension",
    "DELETE",
    { reason: "appeal approved" },
  );
  assert.equal(response.status, 200);
  assert.deepStrictEqual(mocks.unsuspend.mock.calls, [
    [
      {
        actorUserId: "admin_1",
        targetUserId: "admin_2",
        reason: "appeal approved",
      },
    ],
  ]);
  assert.equal(mocks.suspend.mock.calls.length, 0);
});

test("suspending or unsuspending an unknown user is 404 and skips the service", async () => {
  mocks.isAdmin = (id) => id === "admin_1";
  mocks.get.mockResolvedValue(null);
  for (const method of ["POST", "DELETE"] as const) {
    assert.equal(
      (
        await suspendReq("/v1/admin/users/nobody/suspension", method, {
          reason: "spam",
        })
      ).status,
      404,
    );
  }
  assert.equal(mocks.suspend.mock.calls.length, 0);
  assert.equal(mocks.unsuspend.mock.calls.length, 0);
});

test("an empty, blank or over-long reason is rejected before the service", async () => {
  mocks.isAdmin = (id) => id === "admin_1";
  for (const body of [{ reason: "" }, { reason: "   " }, {}]) {
    assert.equal((await suspendReq(suspensionPath, "POST", body)).status, 400);
  }
  for (const method of ["POST", "DELETE"] as const) {
    assert.equal(
      (await suspendReq(suspensionPath, method, { reason: "a".repeat(501) }))
        .status,
      400,
    );
  }
  assert.equal(mocks.suspend.mock.calls.length, 0);
  assert.equal(mocks.unsuspend.mock.calls.length, 0);
});

test("suspending passes actor, target and trimmed reason, then returns the fresh detail", async () => {
  mocks.isAdmin = (id) => id === "admin_1";
  const response = await suspendReq(suspensionPath, "POST", {
    reason: "  spam  ",
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), detail);
  assert.deepStrictEqual(mocks.suspend.mock.calls, [
    [{ actorUserId: "admin_1", targetUserId: "user_1", reason: "spam" }],
  ]);
  assert.equal(mocks.unsuspend.mock.calls.length, 0);
});

test("unsuspending passes actor, target and reason, then returns the fresh detail", async () => {
  mocks.isAdmin = (id) => id === "admin_1";
  const response = await suspendReq(suspensionPath, "DELETE", {
    reason: "appeal approved",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), detail);
  assert.deepStrictEqual(mocks.unsuspend.mock.calls, [
    [
      {
        actorUserId: "admin_1",
        targetUserId: "user_1",
        reason: "appeal approved",
      },
    ],
  ]);
  assert.equal(mocks.suspend.mock.calls.length, 0);
});

test("unsuspending with no body is accepted and reaches the service", async () => {
  mocks.isAdmin = (id) => id === "admin_1";
  const response = await suspendReq(suspensionPath, "DELETE");
  assert.equal(response.status, 200);
  assert.equal(mocks.unsuspend.mock.calls.length, 1);
  const [arg] = mocks.unsuspend.mock.calls[0] as [
    { actorUserId: string; targetUserId: string; reason?: string },
  ];
  assert.equal(arg.actorUserId, "admin_1");
  assert.equal(arg.targetUserId, "user_1");
  assert.equal(arg.reason, undefined);
});
