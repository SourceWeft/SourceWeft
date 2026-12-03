import assert from "node:assert/strict";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins";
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
vi.mock("../chat-activity", () => ({ deleteUserChatActivity: vi.fn() }));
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

test("removing a member deletes their memories in that team", async () => {
  await organizationHooks.afterRemoveMember!(member);

  assert.deepEqual(memory.deleteMemberMemories.mock.calls, [
    [{ userId: "user-1", teamId: "team-1" }],
  ]);
  assert.deepEqual(order, ["revoke", "deleteMemberMemories"]);
});

const memberCleanupFailure = [
  [
    "memory_member_cleanup_failed",
    { organizationId: "team-1", userId: "user-1", error: "db down" },
  ],
];

test("a failed cleanup after removing a member is logged and rethrown", async () => {
  memory.deleteMemberMemories.mockRejectedValue(new Error("db down"));

  await assert.rejects(organizationHooks.afterRemoveMember!(member), /db down/);

  assert.deepEqual(logError.mock.calls, memberCleanupFailure);
});

test.each(["afterAddMember", "afterAcceptInvitation"])(
  "%s deletes no memories",
  async (hook) => {
    await organizationHooks[hook]!(member);

    assert.deepEqual(order, ["revoke", "ensure"]);
  },
);

/**
 * The real organization endpoints over an in-memory store, running the
 * SourceWeft `hooks.after`, so the leave cleanup is tested against what
 * better-auth actually hands that hook.
 */
async function leaveFixture() {
  const server = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "memory-cleanup-hooks-test-secret-32",
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      organization: [],
      member: [],
      invitation: [],
    }),
    emailAndPassword: { enabled: true },
    plugins: [organization()],
    hooks: auth.options.hooks,
  });
  const signUp = async (name: string) => {
    const { headers, response } = await server.api.signUpEmail({
      body: { name, email: `${name}@example.com`, password: "password-123" },
      returnHeaders: true,
    });
    return {
      id: response.user.id,
      headers: new Headers({ cookie: headers.getSetCookie().join("; ") }),
    };
  };
  const owner = await signUp("owner");
  const joiner = await signUp("joiner");
  const team = await server.api.createOrganization({
    body: { name: "Team", slug: "team" },
    headers: owner.headers,
  });
  await server.api.addMember({
    body: { organizationId: team!.id, userId: joiner.id, role: "member" },
  });
  const leave = (who: { headers: Headers }) =>
    server.api.leaveOrganization({
      body: { organizationId: team!.id },
      headers: who.headers,
    });
  return { owner, joiner, teamId: team!.id, leave, signUp };
}

test("leaving a team deletes the leaver's memories in it", async () => {
  const { joiner, teamId, leave } = await leaveFixture();

  await leave(joiner);

  assert.deepEqual(memory.deleteMemberMemories.mock.calls, [
    [{ userId: joiner.id, teamId }],
  ]);
});

test("a refused leave deletes nothing", async () => {
  const { owner, leave, signUp } = await leaveFixture();
  const outsider = await signUp("outsider");

  await assert.rejects(leave(owner), /only owner/i);
  await assert.rejects(leave(outsider), /member not found/i);
  await assert.rejects(leave({ headers: new Headers() }));

  assert.equal(memory.deleteMemberMemories.mock.calls.length, 0);
});

test("a failed cleanup after leaving is logged and rethrown", async () => {
  const { joiner, teamId, leave } = await leaveFixture();
  memory.deleteMemberMemories.mockRejectedValue(new Error("db down"));

  await assert.rejects(leave(joiner), /db down/);

  assert.deepEqual(logError.mock.calls.at(-1), [
    "memory_member_cleanup_failed",
    { organizationId: teamId, userId: joiner.id, error: "db down" },
  ]);
});
