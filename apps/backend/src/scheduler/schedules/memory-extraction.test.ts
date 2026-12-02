import { expect, test, vi } from "vitest";
vi.mock("../../modules/memory/extraction/sweep", () => ({
  scheduleDueMemoryExtractions: vi.fn(),
  purgeSoftDeletedMemories: vi.fn(),
  purgeOldExtractionCalls: vi.fn(),
}));

import { runMemoryExtractionTick } from "./memory-extraction";

test("a failing step does not stop the others", async () => {
  const schedule = vi.fn(async () => {
    throw new Error("boom");
  });
  const purgeMemories = vi.fn(async () => {
    throw new Error("boom");
  });
  const purgeCalls = vi.fn(async () => 2);
  const now = new Date();
  await runMemoryExtractionTick(now, { schedule, purgeMemories, purgeCalls });
  expect(schedule).toHaveBeenCalledWith(now);
  expect(purgeMemories).toHaveBeenCalledWith(now);
  expect(purgeCalls).toHaveBeenCalledWith(now);
});
