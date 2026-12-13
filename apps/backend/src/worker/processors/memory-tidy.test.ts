import assert from "node:assert/strict";
import { test } from "vitest";
import type { Job } from "bullmq";
import { processMemoryTidyJob } from "./memory-tidy";

function job(data: Record<string, unknown>): Job<Record<string, unknown>> {
  return { data } as Job<Record<string, unknown>>;
}

const payload = { userId: "user_1", teamId: "team_1", workspaceId: "ws_1" };

test("a well-formed job runs the tidy for its unit", async () => {
  let seen: unknown;
  const result = await processMemoryTidyJob(job(payload), {
    run: async (unit) => {
      seen = unit;
      return { status: "applied", updated: 1, removed: 1 };
    },
  });
  assert.deepEqual(seen, payload);
  assert.deepEqual(result, { status: "applied", updated: 1, removed: 1 });
});

test("a job missing any unit field is skipped without running", async () => {
  let ran = false;
  const result = await processMemoryTidyJob(job({ userId: "user_1" }), {
    run: async () => {
      ran = true;
      return { status: "applied" };
    },
  });
  assert.equal(ran, false);
  assert.deepEqual(result, { status: "skipped", reason: "invalid_payload" });
});

test("a thrown run is swallowed and reported as a skip by code", async () => {
  const result = await processMemoryTidyJob(job(payload), {
    run: async () => {
      throw Object.assign(new Error("db down"), { code: "DB_UNAVAILABLE" });
    },
  });
  assert.deepEqual(result, { status: "skipped", reason: "DB_UNAVAILABLE" });
});
