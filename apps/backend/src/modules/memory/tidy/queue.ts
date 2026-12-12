/**
 * The background memory tidy job (`memory-tidy`) on the primary queue. The
 * scheduler only queues it; the worker runs the tidy
 * (`worker/processors/memory-tidy.ts`).
 */
import { enqueueWithAudit } from "../../../shared/queue";

export const MEMORY_TIDY_JOB = "memory-tidy";

/** BullMQ runs a lower number first; chat turns and titles carry none. */
export const MEMORY_TIDY_JOB_PRIORITY = 10;

/** One person's memories in one workspace (plus their user-scope memories). */
export type MemoryTidyJobPayload = {
  userId: string;
  teamId: string;
  workspaceId: string;
};

/** One job per unit: queuing it again while it is queued or running is a no-op. */
export function memoryTidyJobId(payload: MemoryTidyJobPayload): string {
  return `${MEMORY_TIDY_JOB}_${payload.userId}_${payload.workspaceId}`;
}

export async function enqueueMemoryTidy(payload: MemoryTidyJobPayload) {
  return enqueueWithAudit(MEMORY_TIDY_JOB, payload, {
    jobId: memoryTidyJobId(payload),
    // Retry is state-driven: the tidy-run table's backoff decides when the next
    // sweep may pick the unit again, so the queue never retries by itself.
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
    priority: MEMORY_TIDY_JOB_PRIORITY,
  });
}
