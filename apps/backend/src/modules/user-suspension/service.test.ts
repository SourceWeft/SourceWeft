import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

// The suspend/restore orchestration, with the store and the revoke step
// stubbed: record-before-revoke order, failure propagation, and the blank
// unsuspend reason that must reach the store as "no reason".
const mocks = vi.hoisted(() => ({
  suspensionRecord: vi.fn(),
  liftSuspensionRecord: vi.fn(),
  revokeUserAccess: vi.fn(),
  order: [] as string[],
}));

vi.mock("./store", () => ({
  suspensionRecord: mocks.suspensionRecord,
  liftSuspensionRecord: mocks.liftSuspensionRecord,
}));
vi.mock("./revoke", () => ({
  revokeUserAccess: mocks.revokeUserAccess,
}));

import { suspendUser, unsuspendUser } from "./service";

beforeEach(() => {
  mocks.order = [];
  mocks.suspensionRecord.mockReset().mockImplementation(async () => {
    mocks.order.push("record");
    return { created: true };
  });
  mocks.liftSuspensionRecord.mockReset().mockResolvedValue({ removed: true });
  mocks.revokeUserAccess.mockReset().mockImplementation(async () => {
    mocks.order.push("revoke");
  });
});

test("suspending records first, then revokes access", async () => {
  await suspendUser({
    actorUserId: "admin_1",
    targetUserId: "user_1",
    reason: "spam",
  });
  assert.deepEqual(mocks.order, ["record", "revoke"]);
  assert.deepStrictEqual(mocks.suspensionRecord.mock.calls, [
    [{ actorUserId: "admin_1", targetUserId: "user_1", reason: "spam" }],
  ]);
  assert.deepStrictEqual(mocks.revokeUserAccess.mock.calls, [["user_1"]]);
});

test("a revocation failure propagates (the user stays suspended for a retry)", async () => {
  mocks.revokeUserAccess.mockRejectedValue(new Error("redis down"));
  await assert.rejects(
    suspendUser({
      actorUserId: "admin_1",
      targetUserId: "user_1",
      reason: "spam",
    }),
    /redis down/,
  );
  // The record was still written before the revocation threw.
  assert.equal(mocks.suspensionRecord.mock.calls.length, 1);
});

test("unsuspending keeps a real reason", async () => {
  await unsuspendUser({
    actorUserId: "admin_1",
    targetUserId: "user_1",
    reason: "appeal approved",
  });
  assert.deepStrictEqual(mocks.liftSuspensionRecord.mock.calls, [
    [
      {
        actorUserId: "admin_1",
        targetUserId: "user_1",
        reason: "appeal approved",
      },
    ],
  ]);
});

test("a blank or missing unsuspend reason reaches the store as undefined", async () => {
  for (const reason of ["   ", "", undefined]) {
    mocks.liftSuspensionRecord.mockClear();
    await unsuspendUser({
      actorUserId: "admin_1",
      targetUserId: "user_1",
      reason,
    });
    assert.deepStrictEqual(mocks.liftSuspensionRecord.mock.calls, [
      [{ actorUserId: "admin_1", targetUserId: "user_1", reason: undefined }],
    ]);
  }
});
