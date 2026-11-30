import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const store = vi.hoisted(() => ({
  resolveWorkspaceAccessRecord: vi.fn(),
  deleteWorkspaceMembershipRecord: vi.fn(),
}));
const removeGuestMembership = vi.hoisted(() => vi.fn());
const deleteMemberMemories = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("./store", () => store);
vi.mock("./guest-store", () => ({ removeGuestMembership }));
vi.mock("../memory", () => ({ deleteMemberMemories }));
vi.mock("../team-audit", () => ({ teamAuditService: { record: vi.fn() } }));
vi.mock("../../shared/config", () => ({
  config: { auth: { webBaseUrl: "https://app.test" } },
}));
vi.mock("../../shared/logger", () => ({ logger: { error: logError } }));

const { workspaceService } = await import("./service");
const { guestService } = await import("./guest-service");

const admin = {
  organizationId: "team-1",
  role: "workspace_admin",
  source: "direct",
  isContainerAdmin: true,
};
const target = {
  organizationId: "team-1",
  role: "editor",
  source: "direct",
  isContainerAdmin: false,
};

/** What the target can still do once their membership row is gone. */
let afterRemoval: unknown;
let removed: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  afterRemoval = null;
  removed = false;
  store.resolveWorkspaceAccessRecord.mockImplementation(
    async ({ userId }: { userId: string }) => {
      if (userId === "admin") return admin;
      return removed ? afterRemoval : target;
    },
  );
  const remove = async () => {
    removed = true;
    return true;
  };
  store.deleteWorkspaceMembershipRecord.mockImplementation(remove);
  removeGuestMembership.mockImplementation(remove);
  deleteMemberMemories.mockResolvedValue(0);
});

const input = { workspaceId: "ws-1", actorUserId: "admin", userId: "user-1" };
const paths = [
  ["member", () => workspaceService.removeWorkspaceMember(input)],
  ["guest", () => guestService.removeGuest(input)],
] as const;
const expected = [
  [{ userId: "user-1", teamId: "team-1", workspaceId: "ws-1" }],
];

test.each(paths)(
  "removing a %s deletes their memories in that workspace",
  async (_kind, remove) => {
    assert.equal((await remove()).ok, true);

    assert.deepEqual(deleteMemberMemories.mock.calls, expected);
  },
);

test.each(paths)(
  "removing a %s who is left with no content role deletes their memories",
  async (_kind, remove) => {
    afterRemoval = { ...target, role: null };

    await remove();

    assert.deepEqual(deleteMemberMemories.mock.calls, expected);
  },
);

test.each(paths)(
  "removing a %s who still has access through the organization keeps memories",
  async (_kind, remove) => {
    afterRemoval = { ...target, source: "derived" };

    assert.equal((await remove()).ok, true);

    assert.equal(deleteMemberMemories.mock.calls.length, 0);
  },
);

test.each(paths)(
  "a failed memory cleanup after removing a %s is logged and rethrown",
  async (_kind, remove) => {
    deleteMemberMemories.mockRejectedValue(new Error("db down"));

    await assert.rejects(remove(), /db down/);

    assert.deepEqual(logError.mock.calls, [
      [
        "memory_workspace_member_cleanup_failed",
        { workspaceId: "ws-1", userId: "user-1", error: "db down" },
      ],
    ]);
  },
);

test.each(paths)(
  "a failed access lookup after removing a %s is logged under the same event",
  async (_kind, remove) => {
    const lookup = store.resolveWorkspaceAccessRecord.getMockImplementation()!;
    store.resolveWorkspaceAccessRecord.mockImplementation(async (query) => {
      if (removed) throw new Error("lookup down");
      return lookup(query);
    });

    await assert.rejects(remove(), /lookup down/);

    assert.deepEqual(logError.mock.calls, [
      [
        "memory_workspace_member_cleanup_failed",
        { workspaceId: "ws-1", userId: "user-1", error: "lookup down" },
      ],
    ]);
    assert.equal(deleteMemberMemories.mock.calls.length, 0);
  },
);
