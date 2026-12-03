import { beforeEach, expect, test, vi } from "vitest";

/**
 * Browser result bodies live only in a one-time Redis key: a 60-second TTL, read
 * exactly once, never in Postgres. A second read, or one from another scope,
 * finds nothing — which the caller turns into RESULT_UNAVAILABLE.
 */

const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  set: vi.fn(),
  eval: vi.fn(),
}));

vi.mock("../../shared/queue", () => ({
  jobsRedisClient: async () => ({ set: state.set, eval: state.eval }),
}));

import { consumeBrowserResult, storeBrowserResult } from "./results";

const scope = { userId: "owner", deviceId: "device", invocationId: "call" };

beforeEach(() => {
  state.values.clear();
  vi.clearAllMocks();
  state.set.mockImplementation(async (key: string, value: string) => {
    state.values.set(key, value);
    return "OK";
  });
  state.eval.mockImplementation(async (_script, _count, key: string) => {
    const value = state.values.get(key) ?? null;
    state.values.delete(key);
    return value;
  });
});

test("stores with a 60s TTL and reads the body exactly once", async () => {
  await storeBrowserResult(scope, { tabs: [1, 2], title: "x" });
  expect(state.set.mock.calls[0]?.slice(2)).toEqual(["EX", 60]);

  expect(await consumeBrowserResult(scope)).toEqual({ tabs: [1, 2], title: "x" });
  expect(await consumeBrowserResult(scope)).toBeNull();
});

test("a different scope cannot read another call's body", async () => {
  await storeBrowserResult(scope, { ok: true });
  expect(await consumeBrowserResult({ ...scope, userId: "intruder" })).toBeNull();
  // The real body is still there for its own scope.
  expect(await consumeBrowserResult(scope)).toEqual({ ok: true });
});

test("a missing key reads as null, never throws", async () => {
  expect(await consumeBrowserResult(scope)).toBeNull();
});
