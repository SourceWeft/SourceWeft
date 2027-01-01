import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { createDrainController } from "./drain-controller";

afterEach(() => {
  vi.useRealTimers();
});

test("reports running until the drain begins", () => {
  const drain = createDrainController();
  assert.deepEqual(drain.snapshot(), { phase: "running" });
});

test("drains until the limit, then reports expired", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const drain = createDrainController();
  let expired = false;
  void drain.whenExpired().then(() => (expired = true)); // asked before begin
  assert.equal(drain.begin(5_000), true);
  assert.deepEqual(drain.snapshot(), {
    phase: "draining",
    startedAt: 1_000_000,
    deadlineAt: 1_005_000,
  });
  await vi.advanceTimersByTimeAsync(4_999);
  assert.equal(expired, false);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(expired, true);
  assert.equal(drain.snapshot().phase, "expired");
});

test("a second begin does not move the limit", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const drain = createDrainController();
  drain.begin(5_000);
  assert.equal(drain.begin(60_000), false);
  await vi.advanceTimersByTimeAsync(5_000);
  assert.deepEqual(drain.snapshot(), {
    phase: "expired",
    startedAt: 1_000_000,
    deadlineAt: 1_005_000,
  });
});
