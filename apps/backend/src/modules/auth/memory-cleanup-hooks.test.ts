import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const memory = vi.hoisted(() => ({
  deleteUserMemories: vi.fn(),
  deleteTeamMemories: vi.fn(),
  deleteMemberMemories: vi.fn(),
}));
const order = vi.hoisted(() => [] as string[]);
const logError = vi.hoisted(() => vi.fn());

// The oauth-provider plugin seeds its resources into PostgreSQL as a side
// effect of construction. Stub it so this stays a unit test.
vi.mock("@better-auth/oauth-provider", () => ({
  oauthProvider: () => ({ id: "oauth-provider" }),
}));
vi.mock("@sourceweft/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sourceweft/db")>()),
  // The sole-owner guard in front of account deletion: no team to hand over.
  // `connect` is what makes Better Auth treat this as a PostgreSQL pool.
  database: {
    query: async () => ({ rows: [] }),
    connect: async () => undefined,
  },
}));
vi.mock("../../shared/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError },
}));
vi.mock("../../billing-host/bindings", () => ({
  billingOrganizationHooks: {},
}));
vi.mock("../memory", () => memory);
vi.mock("../workspace", () => ({
  workspaceService: {
    findPersonalOrganizationMembershipByUser: async () => null,
    revokeOrganizationWorkspaceAccess: async () => {
      order.push("revoke");
    },
    ensureMembershipWorkspace: async () => {
      order.push("ensure");
    },
  },
}));
vi.mock("../team-audit", () => ({ teamAuditService: { record: vi.fn() } }));
vi.mock("../enterprise-sso/lifecycle", () => ({
  reassignSsoProvidersOnUserDelete: vi.fn(),
  deleteSsoProvidersForOrganization: async () => {
    order.push("sso");
  },
}));
vi.mock("./apple-account-tokens", () => ({
  revokeAppleTokensBeforeDelete: vi.fn(),
}));
vi.mock("../connectors", () => ({
  connectorTeamDataRemoval: {
    removeTeams: async () => {
      order.push("connectors");
    },
  },
}));
vi.mock("../artifact-records", () => ({
  artifactRecordsService: { deleteUserData: vi.fn() },
}));
vi.mock("../notifications", () => ({ deleteUserNotifications: vi.fn() }));

const { createSourceweftAuth } = await import("./auth-config");

type Hook = (input: unknown) => Promise<unknown>;

const auth = createSourceweftAuth({ mode: "runtime" });
const beforeDeleteUser = (
  auth.options.user.deleteUser as unknown as { beforeDelete: Hook }
).beforeDelete;
const organizationHooks = (
  auth.options.plugins.find((plugin) => plugin.id === "organization") as {
    options: { organizationHooks: Record<string, Hook> };
  }
).options.organizationHooks;

const member = {
  organization: { id: "team-1", metadata: null },
  user: { id: "user-1" },
};

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  for (const [name, mock] of Object.entries(memory)) {
    mock.mockImplementation(async () => {
      order.push(name);
      return 0;
    });
  }
});

test("deleting an account deletes that user's memories", async () => {
  await beforeDeleteUser({ id: "user-1" });

  assert.deepEqual(memory.deleteUserMemories.mock.calls, [["user-1"]]);
});

test("a failed memory cleanup is logged and stops the account deletion", async () => {
  memory.deleteUserMemories.mockRejectedValue(new Error("db down"));

  await assert.rejects(beforeDeleteUser({ id: "user-1" }), /db down/);

  assert.deepEqual(logError.mock.calls, [
    ["memory_user_cleanup_failed", { userId: "user-1", error: "db down" }],
  ]);
});

test("deleting an organization deletes the team's memories after the steps that can refuse", async () => {
  await organizationHooks.beforeDeleteOrganization!(member);

  assert.deepEqual(memory.deleteTeamMemories.mock.calls, [["team-1"]]);
  assert.deepEqual(order, ["connectors", "sso", "deleteTeamMemories"]);
});

test("a failed team memory cleanup is logged and stops the organization deletion", async () => {
  memory.deleteTeamMemories.mockRejectedValue(new Error("db down"));

  await assert.rejects(
    organizationHooks.beforeDeleteOrganization!(member),
    /db down/,
  );

  assert.deepEqual(logError.mock.calls, [
    [
      "memory_team_cleanup_failed",
      { organizationId: "team-1", error: "db down" },
    ],
  ]);
});

test.each(["afterAddMember", "afterRemoveMember", "afterAcceptInvitation"])(
  "%s deletes the member's memories in that team",
  async (hook) => {
    await organizationHooks[hook]!(member);

    assert.deepEqual(memory.deleteMemberMemories.mock.calls, [
      [{ userId: "user-1", teamId: "team-1" }],
    ]);
    assert.deepEqual(order.slice(0, 2), ["revoke", "deleteMemberMemories"]);
  },
);

test.each(["afterAddMember", "afterRemoveMember", "afterAcceptInvitation"])(
  "%s logs and rethrows a failed memory cleanup",
  async (hook) => {
    memory.deleteMemberMemories.mockRejectedValue(new Error("db down"));

    await assert.rejects(organizationHooks[hook]!(member), /db down/);

    assert.deepEqual(logError.mock.calls, [
      [
        "memory_member_cleanup_failed",
        { organizationId: "team-1", userId: "user-1", error: "db down" },
      ],
    ]);
    // A rejoin must not be re-granted over memories that are still there.
    assert.ok(!order.includes("ensure"));
  },
);
