import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), info: vi.fn() }));

vi.mock("../../modules/indexnow", () => ({
  runConfiguredIndexNowPass: mocks.run,
}));
vi.mock("../../shared/logger", () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn() },
}));

import { INDEXNOW_INTERVAL_MS, scheduleIndexNow } from "./indexnow";

afterEach(() => {
  vi.clearAllMocks();
});

test("the pass runs once an hour", () => {
  assert.equal(INDEXNOW_INTERVAL_MS, 60 * 60 * 1000);
});

test("an interval that fires during a running pass is skipped, and the next one runs", async () => {
  let finish!: () => void;
  mocks.run.mockReturnValueOnce(
    new Promise<unknown>((resolve) => {
      finish = () => resolve({ status: "started" });
    }),
  );
  const first = scheduleIndexNow();
  assert.equal(await scheduleIndexNow(), false);
  assert.equal(mocks.run.mock.calls.length, 1);
  finish();
  assert.equal(await first, true);

  mocks.run.mockResolvedValueOnce({ status: "started" });
  assert.equal(await scheduleIndexNow(), true);
  assert.equal(mocks.run.mock.calls.length, 2);
});

test("a pass that throws releases the guard", async () => {
  mocks.run.mockRejectedValueOnce(new Error("sitemap away"));
  await assert.rejects(scheduleIndexNow(), /sitemap away/);
  mocks.run.mockResolvedValueOnce({ status: "started" });
  assert.equal(await scheduleIndexNow(), true);
});
