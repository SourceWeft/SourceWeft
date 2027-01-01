import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPendingInputEvent, isTerminalPendingInput } from "../src/index";

const t0 = new Date("2026-12-29T00:00:00Z");
const pending = {
  id: "i1",
  threadId: "t1",
  authorUserId: "u1",
  status: "pending" as const,
  holdCode: null,
  steeredRunId: null,
  confirmedAt: null,
  startedRunId: null,
  createdAt: t0,
  updatedAt: t0,
};

test("steer then confirm is terminal and keeps the run id", () => {
  const steered = applyPendingInputEvent(pending, { type: "steer", runId: "r1" }, t0);
  assert.ok(steered.ok && steered.item.status === "steered" && steered.item.steeredRunId === "r1");
  assert.equal(isTerminalPendingInput(steered.item), false);
  const confirmed = applyPendingInputEvent(steered.item, { type: "confirm" }, t0);
  assert.ok(confirmed.ok && isTerminalPendingInput(confirmed.item));
});
test("a confirmed item cannot be released, withdrawn or started", () => {
  const confirmed = { ...pending, status: "steered" as const, steeredRunId: "r1", confirmedAt: t0 };
  for (const event of [{ type: "release", holdCode: null }, { type: "withdraw" }, { type: "claim_start" }] as const) {
    assert.deepEqual(applyPendingInputEvent(confirmed, event, t0), { ok: false, reason: "illegal_transition" });
  }
});
test("a held item is neither steered nor started", () => {
  const held = { ...pending, holdCode: "previous_run_failed" };
  assert.equal(applyPendingInputEvent(held, { type: "steer", runId: "r1" }, t0).ok, false);
  assert.equal(applyPendingInputEvent(held, { type: "claim_start" }, t0).ok, false);
  const resumed = applyPendingInputEvent(held, { type: "resume" }, t0);
  assert.ok(resumed.ok && resumed.item.holdCode === null);
});
test("start conflict returns to pending without a hold; rejection keeps the code", () => {
  const starting = { ...pending, status: "starting" as const };
  const conflict = applyPendingInputEvent(starting, { type: "start_conflict" }, t0);
  assert.ok(conflict.ok && conflict.item.status === "pending" && conflict.item.holdCode === null);
  const rejected = applyPendingInputEvent(starting, { type: "start_rejected", holdCode: "ACCOUNT_SUSPENDED" }, t0);
  assert.ok(rejected.ok && rejected.item.holdCode === "ACCOUNT_SUSPENDED");
});
test("a starting item can be claimed again", () => {
  const starting = { ...pending, status: "starting" as const };
  const t1 = new Date(t0.getTime() + 1000);
  const reclaimed = applyPendingInputEvent(starting, { type: "claim_start" }, t1);
  assert.ok(reclaimed.ok && reclaimed.item.status === "starting" && reclaimed.item.updatedAt.getTime() === t1.getTime());
});
test("hold is only legal from pending", () => {
  const starting = { ...pending, status: "starting" as const };
  const started = { ...pending, status: "started" as const, startedRunId: "r1" };
  const steered = { ...pending, status: "steered" as const, steeredRunId: "r1" };
  const cancelled = { ...pending, status: "cancelled" as const };
  for (const item of [starting, started, steered, cancelled]) {
    assert.deepEqual(applyPendingInputEvent(item, { type: "hold", holdCode: "previous_run_failed" }, t0), {
      ok: false,
      reason: "illegal_transition",
    });
  }
});
