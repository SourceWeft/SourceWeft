import assert from "node:assert/strict";
import { test } from "vitest";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";
import {
  backoffDelayMs,
  MAX_FAILURE_ATTEMPTS,
  runMemoryTidy,
  type RunMemoryTidyDeps,
} from "./run";
import type { TidyMemory } from "./trigger";
import type { TidyState, TidyUnit } from "./state";

const unit: TidyUnit = {
  userId: "user_1",
  teamId: "team_1",
  workspaceId: "ws_1",
};

const profile = {
  profileAlias: "memory-default",
  modelAlias: "memory-default",
  gatewayConfigId: "gw_1",
} as unknown as RuntimeModelGatewayProfile;

const NOW = new Date("2026-06-01T00:00:00Z");
const OLD = new Date("2026-05-01T00:00:00Z");
// Older than the memories' OLD updatedAt, so a change-since-last-tidy exists.
const EARLIER = new Date("2026-04-01T00:00:00Z");

function memory(id: string, overrides: Partial<TidyMemory> = {}): TidyMemory {
  return {
    id,
    scope: overrides.scope ?? "workspace",
    content: overrides.content ?? `memory ${id}`,
    fromByok: overrides.fromByok ?? false,
    locked: overrides.locked ?? false,
    deletedAt: overrides.deletedAt ?? null,
    updatedAt: overrides.updatedAt ?? OLD,
  };
}

type Calls = {
  recordTidied: Array<{ unit: TidyUnit; now: Date }>;
  deferTidy: Array<{ unit: TidyUnit; nextAttemptAt: Date }>;
  holdTidy: Array<{ attempts: number; nextAttemptAt: Date; lastErrorCode: string }>;
  propose: number;
  apply: number;
};

function harness(overrides: Partial<RunMemoryTidyDeps> = {}) {
  const calls: Calls = {
    recordTidied: [],
    deferTidy: [],
    holdTidy: [],
    propose: 0,
    apply: 0,
  };
  const base: RunMemoryTidyDeps = {
    now: () => NOW,
    resolveProfile: async () => profile,
    readState: async () => null,
    isSuspended: async () => false,
    loadSwitches: async () => ({
      memoryEnabled: true,
      workspaceMemoryEnabled: true,
      autoSave: true,
    }),
    loadMemories: async () => [
      memory("a", { content: "likes tea" }),
      memory("b", { content: "likes Tea." }),
    ],
    propose: async () => {
      calls.propose += 1;
      return [{ op: "remove", id: "b", keptId: "a" }];
    },
    apply: async () => {
      calls.apply += 1;
      return { updated: 0, removed: 1, skipped: 0 };
    },
    recordTidied: async (u, now) => {
      calls.recordTidied.push({ unit: u, now });
    },
    deferTidy: async (u, nextAttemptAt) => {
      calls.deferTidy.push({ unit: u, nextAttemptAt });
    },
    holdTidy: async (_u, input) => {
      calls.holdTidy.push(input);
    },
  };
  return { deps: { ...base, ...overrides }, calls };
}

test("a ready unit tidies and reports the applied counts", async () => {
  const { deps, calls } = harness();
  const result = await runMemoryTidy(unit, deps);
  assert.deepEqual(result, { status: "applied", updated: 0, removed: 1 });
  assert.equal(calls.propose, 1);
  assert.equal(calls.apply, 1);
});

test("no profile parks the unit and tidies nothing", async () => {
  const { deps, calls } = harness({ resolveProfile: async () => null });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "profile_unavailable");
  assert.equal(calls.deferTidy.length, 1);
  assert.equal(calls.propose, 0);
});

test("a unit still backing off is deferred without any read", async () => {
  const state: TidyState = {
    lastTidiedAt: OLD,
    attempts: 1,
    nextAttemptAt: new Date(NOW.getTime() + 60_000),
  };
  let proposed = 0;
  const { deps } = harness({
    readState: async () => state,
    propose: async () => {
      proposed += 1;
      return [];
    },
  });
  const result = await runMemoryTidy(unit, deps);
  assert.deepEqual(result, { status: "deferred", reason: "not_due" });
  assert.equal(proposed, 0);
});

test("suspension skips and parks without calling the model", async () => {
  const { deps, calls } = harness({ isSuspended: async () => true });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.reason, "suspended");
  assert.equal(calls.propose, 0);
  assert.equal(calls.deferTidy.length, 1);
  assert.equal(calls.recordTidied.length, 0);
});

test("auto-save off skips the tidy", async () => {
  const { deps, calls } = harness({
    loadSwitches: async () => ({
      memoryEnabled: true,
      workspaceMemoryEnabled: true,
      autoSave: false,
    }),
  });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.reason, "auto_save_off");
  assert.equal(calls.propose, 0);
});

test("BYOK and locked memories are never counted or sent", async () => {
  const { deps, calls } = harness({
    loadMemories: async () => [
      memory("byok", { fromByok: true }),
      memory("locked", { locked: true }),
      memory("only", { content: "the sole tidyable one" }),
    ],
  });
  const result = await runMemoryTidy(unit, deps);
  // Only one tidyable memory remains, so the unit is not due.
  assert.equal(result.reason, "too_few");
  assert.equal(calls.propose, 0);
});

test("no change since the last tidy is skipped", async () => {
  const { deps, calls } = harness({
    readState: async () => ({
      lastTidiedAt: new Date(NOW.getTime() - 48 * 60 * 60 * 1000),
      attempts: 0,
      nextAttemptAt: null,
    }),
    loadMemories: async () => [
      memory("a", { updatedAt: new Date(NOW.getTime() - 72 * 60 * 60 * 1000) }),
      memory("b", { updatedAt: new Date(NOW.getTime() - 72 * 60 * 60 * 1000) }),
    ],
  });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.reason, "no_change");
  assert.equal(calls.propose, 0);
  assert.equal(calls.deferTidy.length, 1);
});

test("an empty plan marks the round processed without applying", async () => {
  const { deps, calls } = harness({ propose: async () => [] });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.reason, "no_operations");
  assert.equal(calls.apply, 0);
  assert.equal(calls.recordTidied.length, 1);
});

test("a failure backs off and retries before the cap", async () => {
  const { deps, calls } = harness({
    readState: async () => ({
      lastTidiedAt: EARLIER,
      attempts: 0,
      nextAttemptAt: null,
    }),
    propose: async () => {
      throw Object.assign(new Error("boom"), { code: "UPSTREAM_TIMEOUT" });
    },
  });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.status, "retry");
  assert.equal(result.reason, "UPSTREAM_TIMEOUT");
  assert.equal(calls.holdTidy.length, 1);
  assert.equal(calls.holdTidy[0]!.attempts, 1);
  assert.equal(
    calls.holdTidy[0]!.nextAttemptAt.getTime(),
    NOW.getTime() + backoffDelayMs(1),
  );
  assert.equal(calls.recordTidied.length, 0);
});

test("the final failed attempt marks the round processed, not another retry", async () => {
  const { deps, calls } = harness({
    readState: async () => ({
      lastTidiedAt: EARLIER,
      attempts: MAX_FAILURE_ATTEMPTS - 1,
      nextAttemptAt: null,
    }),
    propose: async () => {
      throw new Error("still broken");
    },
  });
  const result = await runMemoryTidy(unit, deps);
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "model_failed");
  assert.equal(calls.holdTidy.length, 0);
  assert.equal(calls.recordTidied.length, 1);
});
