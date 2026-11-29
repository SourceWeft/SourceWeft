import type { SkillSubmissionStages } from "@sourceweft/db";
import { logger } from "../../../../shared/logger";
import { GitHubRateLimitedError } from "../../../market/parser/github";
import { RegistrySubmissionError } from "../errors";
import {
  describeIngestError,
  INGEST_DEADLINE_CODE,
  ingestResumeAt,
  IngestSupersededError,
  isTransientIngestError,
  mayWaitForRateLimit,
} from "./errors";
import {
  claimSubmission,
  writeSubmissionProgress,
  type SkillSubmissionRow,
  type SubmissionFence,
  type SubmissionProgressPatch,
} from "./repository";
import {
  defaultIngestDeps,
  GITHUB_INGEST_STAGES,
  type IngestContext,
  type IngestDeps,
  type IngestStage,
} from "./stages";

/**
 * Runs one submission through the stage list, writing progress to its row as it
 * goes: `stage` is where the run is now, `stages` is each stage's status and
 * timing. The row is the only thing a polling client sees, so every transition
 * is persisted before the work it announces begins.
 */

export type IngestRunOutcome =
  | { status: "succeeded"; submissionId: string; skills: number }
  /** Nothing to run: the row is gone or already finished. */
  | { status: "skipped"; submissionId: string }
  /**
   * GitHub's rate limit is spent. The row is back in `queued`, saying so and
   * when it resumes; the caller schedules the run for `resumeAt`.
   */
  | {
      status: "deferred";
      submissionId: string;
      resumeAt: Date;
      submission: Pick<
        SkillSubmissionRow,
        "id" | "scope" | "teamId" | "workspaceId" | "attempts"
      >;
    };

export async function runIngestPipeline(input: {
  submissionId: string;
  signal: AbortSignal;
  /**
   * Whether the queue will run this job again after a transient failure. When
   * it will, the row goes back to `queued` instead of `failed`, so a client
   * never sees a failure that is about to be retried away.
   */
  willRetryTransient: boolean;
  /** Told the file count once a reader has listed the source; see `IngestContext`. */
  onFileCount?: (count: number) => void;
  deps?: Partial<IngestDeps>;
  stages?: readonly IngestStage[];
}): Promise<IngestRunOutcome> {
  const submission = await claimSubmission(input.submissionId);
  if (!submission) {
    return { status: "skipped", submissionId: input.submissionId };
  }
  const fence: SubmissionFence = {
    id: submission.id,
    attempts: submission.attempts,
  };
  const ctx: IngestContext = {
    submission,
    signal: input.signal,
    onFileCount: input.onFileCount,
    deps: { ...defaultIngestDeps, ...input.deps },
  };

  // A suspended submitter's import does no work (Issue #783). A system
  // submission carries no `submittedBy`, so it is always let through. The row
  // is failed with a deterministic code — the same path a non-transient stage
  // failure takes — so the processor turns the throw into an UnrecoverableError
  // and BullMQ spends no further attempts on it.
  const isUserSuspended =
    ctx.deps.isUserSuspended ?? defaultIngestDeps.isUserSuspended!;
  if (submission.submittedBy && (await isUserSuspended(submission.submittedBy))) {
    const suspended = new RegistrySubmissionError(
      "REGISTRY_SUBMISSION_ACCOUNT_SUSPENDED",
      "The submitter's account is suspended",
    );
    await writeSubmissionProgress(fence, {
      status: "failed",
      error: describeIngestError(suspended),
      finishedAt: new Date(),
    }).catch(() => false);
    throw suspended;
  }
  const stagesState: SkillSubmissionStages = {};
  const persist = async (patch: SubmissionProgressPatch) => {
    if (!(await writeSubmissionProgress(fence, patch))) {
      throw new IngestSupersededError(submission.id);
    }
  };

  try {
    for (const stage of input.stages ?? GITHUB_INGEST_STAGES) {
      const startedAt = new Date().toISOString();
      try {
        // Before the stage is announced: a deadline that fired during the
        // previous stage must not show this one as started.
        input.signal.throwIfAborted();
        stagesState[stage.name] = { status: "running", startedAt };
        await persist({ stage: stage.name, stages: stagesState });

        const patch = await stage.run(ctx);

        stagesState[stage.name] = {
          status: "succeeded",
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        await persist({ ...(patch ?? {}), stages: stagesState });
      } catch (caught) {
        if (caught instanceof IngestSupersededError) {
          throw caught;
        }
        // An abort surfaces as whatever the interrupted call rejects with; the
        // signal is the reliable witness that it was the deadline.
        const error = input.signal.aborted
          ? new RegistrySubmissionError(
              INGEST_DEADLINE_CODE,
              "The import did not finish within its time limit",
            )
          : caught;
        stagesState[stage.name] = {
          status: "failed",
          startedAt,
          finishedAt: new Date().toISOString(),
          error: describeIngestError(error),
        };
        if (stage.optional && !input.signal.aborted) {
          logger.warn("Skill ingest optional stage failed", {
            submissionId: submission.id,
            stage: stage.name,
            error: stagesState[stage.name]?.error,
          });
          await persist({ stages: stagesState });
          continue;
        }

        // Rate limited: nothing is wrong with the source, and asking again
        // before GitHub's reset only meets the same answer. The row goes back to
        // `queued` with the reason and the time it resumes, which is what the
        // submitter sees meanwhile — unless it has waited too long already.
        if (error instanceof GitHubRateLimitedError) {
          const resumeAt = ingestResumeAt(error);
          if (mayWaitForRateLimit(submission.createdAt, resumeAt)) {
            await persist({
              stages: stagesState,
              ...(ctx.results ? { results: ctx.results } : {}),
              status: "queued",
              error: describeIngestError(error),
            });
            logger.warn("Skill ingest paused by GitHub's rate limit", {
              submissionId: submission.id,
              stage: stage.name,
              resumeAt: resumeAt.toISOString(),
            });
            return {
              status: "deferred",
              submissionId: submission.id,
              resumeAt,
              submission: {
                id: submission.id,
                scope: submission.scope,
                teamId: submission.teamId,
                workspaceId: submission.workspaceId,
                attempts: submission.attempts,
              },
            };
          }
        }

        const retrying =
          input.willRetryTransient && isTransientIngestError(error);
        // Best effort: if this write is refused the run was superseded, and the
        // original failure is still the more useful thing to surface.
        await writeSubmissionProgress(fence, {
          stages: stagesState,
          ...(ctx.results ? { results: ctx.results } : {}),
          ...(retrying
            ? { status: "queued" as const }
            : {
                status: "failed" as const,
                error: describeIngestError(error),
                finishedAt: new Date(),
              }),
        }).catch(() => false);
        throw error;
      }
    }

    await persist({ status: "succeeded", stage: null, finishedAt: new Date() });
    logger.info("Skill registry submission ingested", {
      submissionId: submission.id,
      source: submission.sourceInput,
      submittedBy: submission.submittedBy,
      skills: ctx.results?.length ?? 0,
    });
    return {
      status: "succeeded",
      submissionId: submission.id,
      skills: ctx.results?.length ?? 0,
    };
  } finally {
    ctx.read?.release?.();
  }
}
