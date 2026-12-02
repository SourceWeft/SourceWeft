/**
 * The automatic memory extraction job (`memory-extract`) on the primary queue.
 * The scheduler only queues it; the worker runs the extraction
 * (`worker/processors/memory-extraction.ts`).
 */
import { enqueueWithAudit } from "../../../shared/queue";

export const MEMORY_EXTRACT_JOB = "memory-extract";

/** BullMQ runs a lower number first; chat turns and titles carry none. */
export const MEMORY_EXTRACT_JOB_PRIORITY = 10;

export type MemoryExtractJobPayload = {
  teamId: string;
  workspaceId: string;
  userId: string;
  threadId: string;
};

/** One job per thread: queuing it again while it is queued or running is a no-op. */
export function memoryExtractJobId(threadId: string): string {
  return `${MEMORY_EXTRACT_JOB}_${threadId}`;
}

export async function enqueueMemoryExtraction(
  payload: MemoryExtractJobPayload,
) {
  return enqueueWithAudit(MEMORY_EXTRACT_JOB, payload, {
    jobId: memoryExtractJobId(payload.threadId),
    // Retry is state-driven: the cursor table's backoff decides when the next
    // sweep may pick the thread again, so the queue never retries by itself.
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
    priority: MEMORY_EXTRACT_JOB_PRIORITY,
  });
}
