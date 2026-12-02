import { describe, expect, test, vi } from "vitest";
vi.mock("@sourceweft/db", () => ({}));
vi.mock("./profile", () => ({ resolveMemoryProfile: vi.fn() }));
vi.mock("./queue", () => ({ enqueueMemoryExtraction: vi.fn() }));

import { scheduleDueMemoryExtractions } from "./sweep";

const due = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    teamId: "team",
    workspaceId: "ws",
    userId: "user",
    threadId: `t${i}`,
  }));

describe("scheduleDueMemoryExtractions", () => {
  test("queues nothing and selects nothing when the profile is missing", async () => {
    const selectDue = vi.fn();
    const enqueue = vi.fn();
    const count = await scheduleDueMemoryExtractions(new Date(), {
      resolveProfile: async () => null,
      selectDue,
      enqueue,
    });
    expect(count).toBe(0);
    expect(selectDue).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("a throwing profile check returns zero", async () => {
    const selectDue = vi.fn();
    const count = await scheduleDueMemoryExtractions(new Date(), {
      resolveProfile: async () => {
        throw new Error("secret chat content");
      },
      selectDue,
      enqueue: vi.fn(),
    });
    expect(count).toBe(0);
    expect(selectDue).not.toHaveBeenCalled();
  });

  test("one failed enqueue does not stop the others", async () => {
    const enqueue = vi.fn(async (p: { threadId: string }) => {
      if (p.threadId === "t1") throw new Error("redis down");
    });
    const count = await scheduleDueMemoryExtractions(new Date(), {
      resolveProfile: async () => ({}),
      selectDue: async () => due(3),
      enqueue,
    });
    expect(count).toBe(2);
    expect(enqueue).toHaveBeenCalledTimes(3);
  });
});
