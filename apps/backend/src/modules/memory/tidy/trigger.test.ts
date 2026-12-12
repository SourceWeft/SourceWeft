import assert from "node:assert/strict";
import { test } from "vitest";
import {
  evaluateTidyTrigger,
  maxUpdatedAt,
  TIDY_MIN_INTERVAL_MS,
  type TidyMemory,
  tidyableMemories,
  tidyRunSkipReason,
} from "./trigger";

function memory(overrides: Partial<TidyMemory> = {}): TidyMemory {
  return {
    id: overrides.id ?? "m1",
    scope: overrides.scope ?? "workspace",
    content: overrides.content ?? "likes tea",
    fromByok: overrides.fromByok ?? false,
    locked: overrides.locked ?? false,
    deletedAt: overrides.deletedAt ?? null,
    updatedAt: overrides.updatedAt ?? new Date("2026-01-01T00:00:00Z"),
  };
}

test("tidyableMemories drops soft-deleted, BYOK and locked rows", () => {
  const rows = [
    memory({ id: "live" }),
    memory({ id: "deleted", deletedAt: new Date() }),
    memory({ id: "byok", fromByok: true }),
    memory({ id: "locked", locked: true }),
  ];
  assert.deepEqual(
    tidyableMemories(rows).map((row) => row.id),
    ["live"],
  );
});

test("maxUpdatedAt returns the newest timestamp or null", () => {
  assert.equal(maxUpdatedAt([]), null);
  const newest = new Date("2026-02-02T00:00:00Z");
  assert.equal(
    maxUpdatedAt([
      memory({ updatedAt: new Date("2026-01-01T00:00:00Z") }),
      memory({ updatedAt: newest }),
    ])?.getTime(),
    newest.getTime(),
  );
});

const now = new Date("2026-03-01T00:00:00Z");

test("a never-tidied unit is due once it has two tidyable memories", () => {
  assert.deepEqual(
    evaluateTidyTrigger({
      tidyableCount: 2,
      newestUpdatedAt: new Date("2026-02-01T00:00:00Z"),
      lastTidiedAt: null,
      now,
    }),
    { ok: true },
  );
});

test("fewer than two tidyable memories is never due", () => {
  assert.deepEqual(
    evaluateTidyTrigger({
      tidyableCount: 1,
      newestUpdatedAt: now,
      lastTidiedAt: null,
      now,
    }),
    { ok: false, reason: "too_few" },
  );
});

test("a unit tidied under 24h ago is too soon", () => {
  const lastTidiedAt = new Date(now.getTime() - (TIDY_MIN_INTERVAL_MS - 1000));
  assert.deepEqual(
    evaluateTidyTrigger({
      tidyableCount: 5,
      newestUpdatedAt: now,
      lastTidiedAt,
      now,
    }),
    { ok: false, reason: "too_soon" },
  );
});

test("no change strictly after the last tidy is not due", () => {
  const lastTidiedAt = new Date(now.getTime() - TIDY_MIN_INTERVAL_MS - 1000);
  // The tidy's own edits land exactly at lastTidiedAt, so == does not re-trigger.
  assert.deepEqual(
    evaluateTidyTrigger({
      tidyableCount: 3,
      newestUpdatedAt: lastTidiedAt,
      lastTidiedAt,
      now,
    }),
    { ok: false, reason: "no_change" },
  );
});

test("a change after the last tidy and past 24h is due", () => {
  const lastTidiedAt = new Date(now.getTime() - TIDY_MIN_INTERVAL_MS - 1000);
  assert.deepEqual(
    evaluateTidyTrigger({
      tidyableCount: 3,
      newestUpdatedAt: new Date(lastTidiedAt.getTime() + 1),
      lastTidiedAt,
      now,
    }),
    { ok: true },
  );
});

test("skip reasons are returned in priority order, else null", () => {
  const on = {
    suspended: false,
    memoryEnabled: true,
    workspaceMemoryEnabled: true,
    autoSave: true,
  };
  assert.equal(tidyRunSkipReason(on), null);
  assert.equal(tidyRunSkipReason({ ...on, suspended: true }), "suspended");
  assert.equal(tidyRunSkipReason({ ...on, memoryEnabled: false }), "memory_off");
  assert.equal(
    tidyRunSkipReason({ ...on, workspaceMemoryEnabled: false }),
    "workspace_off",
  );
  assert.equal(tidyRunSkipReason({ ...on, autoSave: false }), "auto_save_off");
  // Suspension wins over a disabled switch.
  assert.equal(
    tidyRunSkipReason({ ...on, suspended: true, memoryEnabled: false }),
    "suspended",
  );
});
