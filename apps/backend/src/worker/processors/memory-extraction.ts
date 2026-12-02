import type { Job } from "bullmq";
import { logger } from "../../shared/logger";
import {
  runMemoryExtraction,
  toErrorCode,
  type RunMemoryExtractionResult,
} from "../../modules/memory/extraction/run";

export type MemoryExtractionJobDeps = {
  run: (threadId: string) => Promise<RunMemoryExtractionResult>;
};

/**
 * Runs one thread's automatic extraction. The run re-checks everything and
 * keeps its own retry state in the cursor table, and the job has one attempt,
 * so an error is logged by code and swallowed: rethrowing would only mark a
 * job that is deleted on failure anyway, while the next sweep is the retry.
 */
export async function processMemoryExtractionJob(
  job: Job<Record<string, unknown>>,
  deps: Partial<MemoryExtractionJobDeps> = {},
): Promise<RunMemoryExtractionResult> {
  const threadId = job.data.threadId;
  if (typeof threadId !== "string" || threadId.length === 0) {
    return { status: "skipped", reason: "invalid_payload" };
  }
  const run = deps.run ?? ((id: string) => runMemoryExtraction(id));
  try {
    return await run(threadId);
  } catch (error) {
    logger.warn("Memory extraction job failed", {
      threadId,
      code: toErrorCode(error),
    });
    return { status: "skipped", reason: toErrorCode(error) };
  }
}
