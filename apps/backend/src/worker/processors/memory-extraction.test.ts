import type { Job } from "bullmq";
import { expect, test, vi } from "vitest";
import { processMemoryExtractionJob } from "./memory-extraction";

const job = (data: Record<string, unknown>) =>
  ({ id: "memory-extract_t1", data }) as unknown as Job<
    Record<string, unknown>
  >;

test("runs extraction for the job's thread", async () => {
  const run = vi.fn(async () => ({ status: "applied" as const }));
  const result = await processMemoryExtractionJob(job({ threadId: "t1" }), {
    run,
  });
  expect(run).toHaveBeenCalledWith("t1");
  expect(result.status).toBe("applied");
});

test("an error is swallowed after logging", async () => {
  const run = vi.fn(async () => {
    throw new Error("private content");
  });
  const result = await processMemoryExtractionJob(job({ threadId: "t1" }), {
    run,
  });
  expect(result.status).toBe("skipped");
  expect(result.reason).not.toContain("private");
});

test("a payload without a thread id does nothing", async () => {
  const run = vi.fn();
  const result = await processMemoryExtractionJob(job({}), { run });
  expect(run).not.toHaveBeenCalled();
  expect(result.status).toBe("skipped");
});
