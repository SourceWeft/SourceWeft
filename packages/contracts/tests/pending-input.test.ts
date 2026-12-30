import assert from "node:assert/strict";
import { test } from "node:test";
import {
  enqueuePendingInputRequestSchema,
  pendingInputStatusSchema,
  readSteeredInto,
  PENDING_INPUT_MAX_PER_AUTHOR,
  PENDING_INPUT_STARTING_STALE_MS,
} from "../src/pending-input";

test("status values are the five from the design", () => {
  assert.deepEqual(pendingInputStatusSchema.options, [
    "pending",
    "starting",
    "started",
    "steered",
    "cancelled",
  ]);
  assert.equal(PENDING_INPUT_MAX_PER_AUTHOR, 10);
  assert.equal(PENDING_INPUT_STARTING_STALE_MS, 60_000);
});

test("enqueue requires a web run key and rejects run-control fields", () => {
  assert.equal(
    enqueuePendingInputRequestSchema.safeParse({ content: "hi", runKey: "x" })
      .success,
    false,
  );
  const ok = enqueuePendingInputRequestSchema.safeParse({
    content: "hi",
    runKey: "sourceweft-web-run:abc",
  });
  assert.equal(ok.success, true);
  assert.equal("mode" in enqueuePendingInputRequestSchema.shape, false);
  assert.equal(
    "toolApprovalResume" in enqueuePendingInputRequestSchema.shape,
    false,
  );
});

test("readSteeredInto accepts only a complete marker", () => {
  assert.deepEqual(
    readSteeredInto({ steeredInto: { runId: "r1", assistantMessageId: "a1" } }),
    { runId: "r1", assistantMessageId: "a1" },
  );
  assert.equal(readSteeredInto({ steeredInto: { runId: "r1" } }), null);
  assert.equal(readSteeredInto(null), null);
});
