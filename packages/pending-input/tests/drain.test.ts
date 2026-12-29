import assert from "node:assert/strict";
import { test } from "node:test";
import { decideDrain, isParkedOnUser } from "../src/index";

const now = new Date("2026-12-29T00:10:00Z");
const head = { id: "i1", status: "pending" as const, holdCode: null, updatedAt: now };
const idle = { hasActiveRun: false, parkedOnUser: false, lastRunOutcome: "completed" as const, head, now };

test("the four ways a run can end", () => {
  assert.deepEqual(decideDrain("run_ended", idle), { type: "start_head", itemId: "i1" });
  assert.deepEqual(decideDrain("run_ended", { ...idle, lastRunOutcome: "cancelled" }), { type: "start_head", itemId: "i1" });
  assert.deepEqual(decideDrain("run_ended", { ...idle, lastRunOutcome: "failed" }),
    { type: "hold_head", itemId: "i1", holdCode: "previous_run_failed" });
  assert.deepEqual(decideDrain("run_ended", { ...idle, parkedOnUser: true }), { type: "none", reason: "parked_on_user" });
});
test("automatic triggers respect the park, user actions do not", () => {
  const parked = { ...idle, parkedOnUser: true };
  for (const trigger of ["run_ended", "head_withdrawn", "recovery"] as const) {
    assert.deepEqual(decideDrain(trigger, parked), { type: "none", reason: "parked_on_user" });
  }
  for (const trigger of ["enqueue", "resume", "questions_ended"] as const) {
    assert.deepEqual(decideDrain(trigger, parked), { type: "start_head", itemId: "i1" });
  }
});
test("withdrawing the head after a failed run moves the pause to the new head", () => {
  assert.deepEqual(decideDrain("head_withdrawn", { ...idle, lastRunOutcome: "failed" }),
    { type: "hold_head", itemId: "i1", holdCode: "previous_run_failed" });
});
test("a user message after a failed run still starts", () => {
  assert.deepEqual(decideDrain("enqueue", { ...idle, lastRunOutcome: "failed" }), { type: "start_head", itemId: "i1" });
});
test("nothing happens with an active run, an empty queue or a held head", () => {
  assert.deepEqual(decideDrain("enqueue", { ...idle, hasActiveRun: true }), { type: "none", reason: "active_run" });
  assert.deepEqual(decideDrain("run_ended", { ...idle, head: null }), { type: "none", reason: "empty" });
  assert.deepEqual(decideDrain("enqueue", { ...idle, head: { ...head, holdCode: "previous_run_failed" } }), { type: "none", reason: "head_held" });
});
test("a starting head is reclaimed only after 60 seconds", () => {
  const starting = (ageMs: number) => ({ ...idle, head: { ...head, status: "starting" as const, updatedAt: new Date(now.getTime() - ageMs) } });
  assert.deepEqual(decideDrain("recovery", starting(60_000)), { type: "none", reason: "starting_in_progress" });
  assert.deepEqual(decideDrain("recovery", starting(60_001)), { type: "start_head", itemId: "i1" });
});
test("parked means a completed run that asked the user and was not ended", () => {
  assert.equal(isParkedOnUser({ status: "completed", finishReason: "user_question_requested", endedByUser: false }), true);
  assert.equal(isParkedOnUser({ status: "completed", finishReason: "tool_confirmation_requested", endedByUser: false }), true);
  assert.equal(isParkedOnUser({ status: "completed", finishReason: "user_question_requested", endedByUser: true }), false);
  assert.equal(isParkedOnUser({ status: "completed", finishReason: "stop", endedByUser: false }), false);
  assert.equal(isParkedOnUser({ status: "failed", finishReason: "user_question_requested", endedByUser: false }), false);
  assert.equal(isParkedOnUser(null), false);
});
