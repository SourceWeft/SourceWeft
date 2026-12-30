import assert from "node:assert/strict";
import { test } from "vitest";
import { drainCapabilityOf, undeclaredDrainJobNames } from "./job-drain-capabilities";

test("chat turns, the welcome email and ordinary jobs each have their class", () => {
  assert.equal(drainCapabilityOf("thread-chat-run"), "chat-turn");
  assert.equal(drainCapabilityOf("welcome-email"), "run-once");
  assert.equal(drainCapabilityOf("connector-sync"), "rerunnable");
  assert.equal(drainCapabilityOf("skill-registry-ingest"), "rerunnable");
});

test("a job name with no declaration is not returned to the queue", () => {
  assert.equal(drainCapabilityOf("video-presentation-render"), "run-once");
});

test("undeclared names are listed", () => {
  assert.deepEqual(
    undeclaredDrainJobNames(["connector-sync", "new-job", "welcome-email"]),
    ["new-job"],
  );
});
