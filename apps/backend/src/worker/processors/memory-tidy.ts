import type { Job } from "bullmq";
import { logger } from "../../shared/logger";
import {
  runMemoryTidy,
  toErrorCode,
  type RunMemoryTidyResult,
} from "../../modules/memory/tidy/run";
import type { TidyUnit } from "../../modules/memory/tidy/state";

export type MemoryTidyJobDeps = {
  run: (unit: TidyUnit) => Promise<RunMemoryTidyResult>;
};

/**
 * Runs one unit's background tidy. The run re-checks everything and keeps its
 * own retry state in the tidy-run table, and the job has one attempt, so an
 * error is logged by code and swallowed: rethrowing would only mark a job that
 * is deleted on failure anyway, while the next sweep is the retry.
 */
export async function processMemoryTidyJob(
  job: Job<Record<string, unknown>>,
  deps: Partial<MemoryTidyJobDeps> = {},
): Promise<RunMemoryTidyResult> {
  const { userId, teamId, workspaceId } = job.data;
  if (
    typeof userId !== "string" ||
    typeof teamId !== "string" ||
    typeof workspaceId !== "string" ||
    userId.length === 0 ||
    teamId.length === 0 ||
    workspaceId.length === 0
  ) {
    return { status: "skipped", reason: "invalid_payload" };
  }
  const unit: TidyUnit = { userId, teamId, workspaceId };
  const run = deps.run ?? ((target: TidyUnit) => runMemoryTidy(target));
  try {
    return await run(unit);
  } catch (error) {
    logger.warn("Memory tidy job failed", {
      userId,
      workspaceId,
      code: toErrorCode(error),
    });
    return { status: "skipped", reason: toErrorCode(error) };
  }
}
