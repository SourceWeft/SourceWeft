import assert from "node:assert/strict";
import { test, vi } from "vitest";

// The tick always injects its steps, so the real sweep (which imports the
// database) is never needed; mock it out so importing the tick does not pull a
// live DATABASE_URL into the unit lane.
vi.mock("../../modules/memory/tidy/sweep", () => ({
  scheduleDueMemoryTidies: vi.fn(),
  purgeSoftDeletedMemories: vi.fn(),
}));

const { runMemoryTidyTick } = await import("./memory-tidy");

test("a tick schedules and purges, isolating each step's failure", async () => {
  const calls: string[] = [];
  await runMemoryTidyTick(new Date(), {
    schedule: async () => {
      calls.push("schedule");
      return 3;
    },
    purgeMemories: async () => {
      calls.push("purge");
      throw new Error("purge blew up");
    },
  });
  // The purge threw, but the tick still ran the schedule step and did not throw.
  assert.deepEqual(calls, ["schedule", "purge"]);
});

test("a failing schedule step does not stop the purge", async () => {
  const calls: string[] = [];
  await runMemoryTidyTick(new Date(), {
    schedule: async () => {
      throw new Error("schedule blew up");
    },
    purgeMemories: async () => {
      calls.push("purge");
      return 0;
    },
  });
  assert.deepEqual(calls, ["purge"]);
});
