import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

// revokeUserAccess with every I/O boundary stubbed: it must stop a user's live
// runs by id through the membership-free path, never the owner-gated stopRun
// (which 404s once a suspended user has been removed from the run's workspace).
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  deleteUserSessions: vi.fn(),
  closeLocalConnection: vi.fn(),
  stopRun: vi.fn(),
  stopRunForRevocation: vi.fn(),
}));

vi.mock("@sourceweft/db", () => ({ database: { query: mocks.query } }));
vi.mock("../auth/auth", () => ({
  auth: {
    $context: Promise.resolve({
      internalAdapter: { deleteUserSessions: mocks.deleteUserSessions },
    }),
  },
}));
vi.mock("../devices/connection-lifecycle", () => ({
  closeLocalConnection: mocks.closeLocalConnection,
}));
vi.mock("../threads", () => ({
  durableChatRunService: {
    stopRun: mocks.stopRun,
    stopRunForRevocation: mocks.stopRunForRevocation,
  },
}));

import { revokeUserAccess } from "./revoke";

beforeEach(() => {
  mocks.query.mockReset().mockImplementation((sql: string) => {
    if (sql.includes("chat_thread_runs")) {
      return Promise.resolve({ rows: [{ id: "run-1" }, { id: "run-2" }] });
    }
    if (sql.includes("local_devices")) {
      return Promise.resolve({
        rows: [{ id: "dev-1", connectionId: "conn-1" }],
      });
    }
    return Promise.resolve({ rows: [] });
  });
  mocks.deleteUserSessions.mockReset().mockResolvedValue(undefined);
  mocks.closeLocalConnection.mockReset().mockResolvedValue(undefined);
  mocks.stopRun.mockReset().mockResolvedValue(undefined);
  mocks.stopRunForRevocation.mockReset().mockResolvedValue(undefined);
});

test("stops live runs by id through the membership-free path, never stopRun", async () => {
  await revokeUserAccess("user-1");

  assert.deepStrictEqual(mocks.deleteUserSessions.mock.calls, [["user-1"]]);
  assert.deepStrictEqual(mocks.closeLocalConnection.mock.calls, [
    ["dev-1", "conn-1"],
  ]);
  assert.deepStrictEqual(mocks.stopRunForRevocation.mock.calls, [
    ["run-1"],
    ["run-2"],
  ]);
  // The regression: the owner-gated stop must never be used here.
  assert.equal(mocks.stopRun.mock.calls.length, 0);
});

test("a run that cannot be stopped rejects the whole revocation (for retry)", async () => {
  mocks.stopRunForRevocation.mockRejectedValueOnce(new Error("run gone"));
  await assert.rejects(revokeUserAccess("user-1"), /run gone/);
});
