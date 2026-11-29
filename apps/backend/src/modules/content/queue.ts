import type { DeliverableJobEnvelope } from "@sourceweft/capability-contracts";
import type { TableColumnInput } from "@sourceweft/contracts/table";
import { config } from "../../shared/config";
import {
  deliverablesQueue,
  enqueueWithAudit,
  jobsQueue,
} from "../../shared/queue";
import type {
  LlmExecutionConfig,
  LlmThinkingConfig,
} from "./model-gateway-audit";

export const SOURCE_PARSE_JOB = "source-parse";
export const SOURCE_PARSE_POLL_JOB = "source-parse-poll";
export const CONNECTOR_SYNC_JOB = "connector-sync";
export const THREAD_TITLE_GENERATE_JOB = "thread-title-generate";
export const THREAD_CHAT_RUN_JOB = "thread-chat-run";
export const SOURCE_GUIDE_GENERATE_JOB = "source-guide-generate";
export const SOURCE_PARSE_JOB_ATTEMPTS = 2;
export const DELIVERABLES_QUEUE_JOB_ATTEMPTS = 1;
const SOURCE_PARSE_JOB_BACKOFF_MS = 5_000;

export type SourceParseJobPayload = {
  sourceId: string;
  sourceRevisionId: string;
  workspaceId: string;
  teamId: string;
  userId: string;
  idempotencyKey?: string;
  forceRefresh?: boolean;
};

export type SourceParsePollJobPayload = SourceParseJobPayload & {
  backendId: string;
  taskId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  parsingConfig: {
    chunkSize: number;
    parserVersion: string;
  };
  attempt: number;
};

export type ThreadTitleGenerateJobPayload = {
  teamId: string;
  workspaceId: string;
  threadId: string;
  traceId?: string;
  userId: string;
  userMessageId: string;
  messageContent: string;
  profileAlias: string;
  modelAlias: string;
  providerModel?: string;
  gatewayConfigId: string;
  expectedTitle: string;
  llm?: {
    executionMode: "BYOK";
    byokModelId: string;
    credentialId?: string;
    providerHint?: string;
    providerModel?: string;
    modelAlias?: string;
  };
  /**
   * Thinking config of the originating chat turn, carried so the worker can
   * force reasoning OFF for the title while keeping the model's
   * `supportedParameters`. See `generateThreadTitle`.
   */
  thinking?: LlmThinkingConfig;
};

export type ThreadTitleGenerateJobResult =
  | {
      status: "applied";
      threadId: string;
      title: string;
    }
  | {
      status: "skipped";
      threadId: string;
      reason:
        | "missing-thread"
        | "renamed-thread"
        | "empty-title"
        | "account-suspended";
    };

export type ThreadChatRunJobPayload = {
  runId: string;
  teamId: string;
  workspaceId: string;
  threadId: string;
  userId: string;
};

export type ConnectorSyncJobPayload = {
  runId: string;
  teamId: string;
  workspaceId: string;
  connectorId: string;
  userId: string;
  targetExternalIds?: string[];
};

/**
 * Payload of a deliverable job, as the dispatch side sees it.
 *
 * The base is the same `DeliverableJobEnvelope` the worker host consumes — the
 * two halves of one round trip, declared once in `capability-contracts`. Fields
 * beyond it are the dispatching capability's own business (a request key, a
 * narration flag, whatever its pipeline reads back out of `request`): they are
 * carried through untouched and never interpreted here.
 */
export type DeliverableJobPayload = DeliverableJobEnvelope & {
  readonly llm?: LlmExecutionConfig;
  readonly [key: string]: unknown;
};

export type EnqueueDeliverableJobInput = {
  /**
   * BullMQ job name, supplied by the capability from its own manifest
   * (`contributes.tools[].runtime.pipeline.jobName`) — the same field the
   * worker's pipeline registry reads to build its processor map.
   */
  readonly jobName: string;
  /** Idempotency key: one job id, one run. */
  readonly jobId: string;
  readonly payload: DeliverableJobPayload;
};

export type ThreadChatRunJobResult =
  | {
      status: "completed" | "waiting_for_approval";
      runId: string;
      assistantMessageId: string | null;
    }
  | {
      status: "cancelled" | "failed";
      runId: string;
      assistantMessageId: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  | {
      /**
       * A redelivered job (BullMQ stall redelivery) found the run already
       * claimed by a live execution and did nothing.
       */
      status: "skipped";
      runId: string;
      assistantMessageId: string | null;
    };

export async function enqueueSourceParseJob(payload: SourceParseJobPayload) {
  return jobsQueue.add(SOURCE_PARSE_JOB, payload, {
    jobId: payload.idempotencyKey,
    attempts: SOURCE_PARSE_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: SOURCE_PARSE_JOB_BACKOFF_MS },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
}

export async function enqueueSourceParsePollJob(
  payload: SourceParsePollJobPayload,
  delayMs: number,
) {
  return jobsQueue.add(SOURCE_PARSE_POLL_JOB, payload, {
    delay: delayMs,
    jobId: `${payload.idempotencyKey ?? `${SOURCE_PARSE_POLL_JOB}_${payload.sourceId}_${payload.taskId}`}_${payload.attempt}`,
    attempts: SOURCE_PARSE_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: SOURCE_PARSE_JOB_BACKOFF_MS },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
}

export async function enqueueThreadTitleGenerateJob(
  payload: ThreadTitleGenerateJobPayload,
) {
  const jobId = `thread-title_${payload.threadId}_${payload.userMessageId}`;
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return existing;
  }

  try {
    return await jobsQueue.add(THREAD_TITLE_GENERATE_JOB, payload, {
      jobId,
      // A title is best-effort with a first-message fallback, so cap retries
      // low: without this a slow/erroring model turned into ~30s of backoff.
      attempts: 2,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    });
  } catch (error) {
    const duplicate = await jobsQueue.getJob(jobId);
    if (duplicate) {
      return duplicate;
    }
    throw error;
  }
}

export type SourceGuideGenerateJobPayload = {
  teamId: string;
  workspaceId: string;
  sourceId: string;
  /** The person who added the source or asked for the guide, if any. */
  initiatorUserId: string | null;
  trigger: "auto" | "manual";
};

export async function enqueueSourceGuideGenerateJob(
  payload: SourceGuideGenerateJobPayload,
  dedupeKey: string,
) {
  const jobId = `source-guide_${payload.sourceId}_${dedupeKey}`;
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return existing;
  }
  return jobsQueue.add(SOURCE_GUIDE_GENERATE_JOB, payload, {
    jobId,
    // A guide is optional; retry briefly, then leave it failed and retryable.
    attempts: 2,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
}

export const STUDY_GENERATE_JOB = "study-generate";
/** Queue attempts of one study generation; the engine resumes from its checkpoint. */
export const STUDY_GENERATE_JOB_ATTEMPTS = 2;

/**
 * One study artifact version to generate. Built by the server from an
 * authorized request; the processor still re-reads the artifact and takes its
 * tenancy from the row it finds there.
 */
export type StudyGenerateJobPayload = {
  teamId: string;
  workspaceId: string;
  threadId: string;
  artifactId: string;
  versionNo: number;
  userId: string;
  artifactType: "flashcards" | "quiz" | "mindmap";
  sourceIds: string[];
  options?: {
    size?: "fewer" | "standard" | "more";
    count?: number;
    difficulty?: "easy" | "mixed" | "hard";
    language?: string;
    focus?: string;
  };
  uiLocale: string;
};

export function studyGenerateJobId(artifactId: string, versionNo: number) {
  return `study_${artifactId}_${versionNo}`;
}

/**
 * Queues the generation of one version. The job id is the version, so a second
 * request for the same version finds the first job instead of adding another:
 * `created: false` tells the caller it was already queued.
 */
export async function enqueueStudyGenerateJob(
  payload: StudyGenerateJobPayload,
) {
  const jobId = studyGenerateJobId(payload.artifactId, payload.versionNo);
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return { created: false as const };
  }
  await jobsQueue.add(STUDY_GENERATE_JOB, payload, {
    jobId,
    attempts: STUDY_GENERATE_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
  return { created: true as const };
}

export const TABLE_GENERATE_JOB = "table-generate";
/** Queue attempts of one table generation; the engine resumes from its checkpoint. */
export const TABLE_GENERATE_JOB_ATTEMPTS = 2;

/**
 * One table version to generate. Built by the server from an authorized
 * request; the processor still re-reads the artifact and takes its tenancy from
 * the row it finds there.
 */
export type TableGenerateJobPayload = {
  teamId: string;
  workspaceId: string;
  threadId: string;
  artifactId: string;
  versionNo: number;
  userId: string;
  sourceIds: string[];
  columns: TableColumnInput[];
  instruction?: string;
  language?: string;
  uiLocale: string;
};

export function tableGenerateJobId(artifactId: string, versionNo: number) {
  return `table_${artifactId}_${versionNo}`;
}

/**
 * Queues the generation of one table version. The job id is the version, so a
 * second request for the same version finds the first job instead of adding
 * another: `created: false` tells the caller it was already queued.
 */
export async function enqueueTableGenerateJob(payload: TableGenerateJobPayload) {
  const jobId = tableGenerateJobId(payload.artifactId, payload.versionNo);
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return { created: false as const };
  }
  await jobsQueue.add(TABLE_GENERATE_JOB, payload, {
    jobId,
    attempts: TABLE_GENERATE_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
  return { created: true as const };
}

export const RESEARCH_JOB = "source-research";
/** Queue attempts of one research run; the loop resumes from its saved ledger. */
export const RESEARCH_JOB_ATTEMPTS = 2;

/**
 * One deep-research run to execute. Built by the server from an authorized
 * request; the processor re-reads the run row and takes its tenancy from there.
 */
export type ResearchJobPayload = {
  runId: string;
  teamId: string;
  workspaceId: string;
  userId: string;
};

export function researchJobId(runId: string) {
  return `research_${runId}`;
}

/**
 * Queues one research run. The job id is the run, so a redelivered or repeated
 * request for the same run finds the first job instead of adding another:
 * `created: false` tells the caller it was already queued.
 */
export async function enqueueResearchJob(payload: ResearchJobPayload) {
  const jobId = researchJobId(payload.runId);
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return { created: false as const };
  }
  await jobsQueue.add(RESEARCH_JOB, payload, {
    jobId,
    attempts: RESEARCH_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
  return { created: true as const };
}

const THREAD_CHAT_RUN_JOB_ID_PREFIX = `${THREAD_CHAT_RUN_JOB}_`;

/** The deterministic queue job id of a durable chat run. */
export function threadChatRunJobId(runId: string) {
  return `${THREAD_CHAT_RUN_JOB_ID_PREFIX}${runId}`;
}

/**
 * Inverse of `threadChatRunJobId`: the run id a chat-run job id names, or null
 * when the id is not a chat-run job id. The result is only a lookup key; it
 * never authorizes anything on its own.
 */
export function parseThreadChatRunJobId(jobId: string): string | null {
  if (!jobId.startsWith(THREAD_CHAT_RUN_JOB_ID_PREFIX)) {
    return null;
  }
  const runId = jobId.slice(THREAD_CHAT_RUN_JOB_ID_PREFIX.length);
  return runId ? runId : null;
}

export async function enqueueThreadChatRunJob(
  payload: ThreadChatRunJobPayload,
  // A priority above zero runs after every job without one, so background
  // turns (scheduled runs) do not hold up a person waiting on a reply.
  options: { priority?: number } = {},
) {
  const jobId = threadChatRunJobId(payload.runId);
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    return existing;
  }

  try {
    return await jobsQueue.add(THREAD_CHAT_RUN_JOB, payload, {
      jobId,
      ...(options.priority ? { priority: options.priority } : {}),
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 100,
    });
  } catch (error) {
    const duplicate = await jobsQueue.getJob(jobId);
    if (duplicate) {
      return duplicate;
    }
    throw error;
  }
}

export async function enqueueConnectorSyncJob(
  payload: ConnectorSyncJobPayload,
) {
  const jobId = `connector_sync_${payload.connectorId}_${payload.runId}`;
  const existing = await jobsQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === "failed") {
      await existing.retry();
      return existing;
    }
    if (state === "completed") {
      // A completed queue entry paired with a non-terminal DB run means the
      // dispatch/result handshake was interrupted. Recreate the same job ID.
      await existing.remove();
    } else {
      return existing;
    }
  }

  try {
    return await jobsQueue.add(CONNECTOR_SYNC_JOB, payload, {
      jobId,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    });
  } catch (error) {
    const duplicate = await jobsQueue.getJob(jobId);
    if (duplicate) {
      return duplicate;
    }
    throw error;
  }
}

export async function getConnectorSyncJobState(input: {
  connectorId: string;
  runId: string;
}) {
  const job = await jobsQueue.getJob(
    `connector_sync_${input.connectorId}_${input.runId}`,
  );
  return job ? await job.getState() : null;
}

/**
 * Dispatch half of the deliverable round trip: capability-agnostic.
 *
 * The host names no capability and no job — it takes the job name the
 * capability declared, the id it chose, and the payload it built, applies the
 * deliverables queue's shared retry/idempotency policy, and enqueues. An
 * existing non-failed job is returned as is; a failed one is retried in place.
 */
export async function enqueueDeliverableJob({
  jobName,
  jobId,
  payload,
}: EnqueueDeliverableJobInput) {
  const existing = await deliverablesQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state !== "failed") {
      return existing;
    }
    await existing.retry("failed", {
      resetAttemptsMade: true,
      resetAttemptsStarted: true,
    });
    return existing;
  }

  try {
    return await enqueueWithAudit(
      jobName,
      payload,
      {
        jobId,
        attempts: DELIVERABLES_QUEUE_JOB_ATTEMPTS,
        backoff: { type: "exponential", delay: 2_000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
      {
        queue: deliverablesQueue,
        queueName: config.deliverablesQueueName,
      },
    );
  } catch (error) {
    const duplicate = await deliverablesQueue.getJob(jobId);
    if (duplicate) {
      return duplicate;
    }
    throw error;
  }
}
