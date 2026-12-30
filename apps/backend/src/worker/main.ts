import { validateBillingStartup } from "../billing-host/bindings";
import { Worker, type Job } from "bullmq";
import { config } from "../shared/config";
import { buildAuditInputFromJob, recordJobAudit } from "../shared/jobs-audit";
import { logger } from "../shared/logger";
import { metrics } from "../shared/metrics";
import {
  ensureModelConfigAvailable,
  modelCatalog,
  syncGlobalModelGatewayConfigAtStartup,
} from "../shared/model-gateway/index";
import { connectionOptions } from "../shared/redis-connection";
import { buildWorkerJobFailureLog } from "./job-failure-log";
import { createWorkerShutdown } from "./shutdown";
import { workerDrain } from "./drain-controller";
import {
  drainCapabilityOf,
  undeclaredDrainJobNames,
} from "./job-drain-capabilities";
import { createDrainJobRunner } from "./drain-job";
import { startServiceHeartbeat } from "../shared/service-heartbeat";
import {
  installWorkerProcessErrorGuards,
  runWorkerJobWithIsolation,
} from "./job-isolation";
import { processConnectorSyncJob } from "./processors/connector-sync";
import { runMarketAiJob } from "./market-ai-job";
import {
  processSourceParseJob,
  processSourceParsePollJob,
} from "./processors/source-parse";
import { processSyncModelPricingJob } from "./processors/sync-model-pricing";
import { processProviderCostReconciliationJob } from "../shared/model-gateway/provider-cost-reconciliation";
import { processThreadTitleGenerateJob } from "./processors/thread-title";
import { processMemoryTidyJob } from "./processors/memory-tidy";
import { MEMORY_TIDY_JOB } from "../modules/memory/tidy/queue";
import { processWelcomeEmailJob } from "./processors/welcome-email";
import { WELCOME_EMAIL_JOB } from "../modules/onboarding/welcome-email";
import { processSourceGuideGenerateJob } from "./processors/source-guide";
import { processStudyGenerateJob } from "./processors/study";
import { processTableGenerateJob } from "./processors/table";
import { processSourceResearchJob } from "./processors/research";
import { processSkillOverviewGenerateJob } from "./processors/skill-overview-generate";
import { SKILL_OVERVIEW_GENERATE_JOB } from "../modules/skills/market/overview-queue";
import { processMcpReadmeFetchJob } from "./processors/mcp-readme-fetch";
import { MCP_README_FETCH_JOB } from "../modules/market/readme/readme-queue";
import { processMcpOverviewGenerateJob } from "./processors/mcp-overview-generate";
import { MCP_OVERVIEW_GENERATE_JOB } from "../modules/market/overview/queue";
import { processMcpSummaryTranslationJob } from "./processors/mcp-summary-translation";
import { MCP_SUMMARY_TRANSLATION_JOB } from "../modules/market/metadata/summary-translation-queue";
import { processMcpStdioValidateJob } from "./processors/mcp-stdio-validate";
import { MCP_STDIO_VALIDATE_JOB } from "../modules/market/validation/stdio-queue";
import {
  handleSkillIngestJobFailure,
  processSkillRegistryIngestJob,
  SKILL_INGEST_WORKER_CONCURRENCY,
} from "./processors/skill-registry-ingest";
import { SKILL_REGISTRY_INGEST_JOB } from "../modules/skills/registry/ingest/queue";
import { handleDeliverableJobFailure } from "./deliverable-host/job-failure-boundary";
import { buildDeliverableProcessorMap } from "./deliverable-host/registry";
import {
  failThreadRunAtProcessorBoundary,
  processThreadChatRunJob,
} from "./processors/thread-chat-run";
import {
  agentSandboxService,
  interruptActiveChatRuns,
} from "../modules/threads";
import { connectorAdaptersReady } from "../modules/connectors";
import { registerAssistantTurnProviders } from "../modules/assistants";

validateBillingStartup();
await syncGlobalModelGatewayConfigAtStartup({ syncPricing: false });
modelCatalog.startAutoRefresh(config.modelCatalogRefreshIntervalMs);
await ensureModelConfigAvailable();
// Connectors are contributed by capabilities, so registering them reads
// manifests. Await it before serving so the registry is never consulted empty.
await connectorAdaptersReady();
// Workspace assistant conversations get their tools and instructions from
// these providers; a turn in one without its provider fails.
registerAssistantTurnProviders();
// Chat-run and billing counters are incremented in this process; without the
// flush they would accumulate and never appear in the logs.
metrics.startPeriodicFlush();

type JobPayload = Record<string, unknown>;
type JobProcessor = (job: Job<JobPayload>) => Promise<unknown>;

const primaryProcessors: Record<string, JobProcessor> = {
  "connector-sync": processConnectorSyncJob,
  "source-parse": processSourceParseJob,
  "source-parse-poll": processSourceParsePollJob,
  "sync-model-pricing": processSyncModelPricingJob,
  "reconcile-provider-cost": processProviderCostReconciliationJob,
  "thread-chat-run": processThreadChatRunJob,
  "thread-title-generate": processThreadTitleGenerateJob,
  [MEMORY_TIDY_JOB]: (job) => processMemoryTidyJob(job),
  [WELCOME_EMAIL_JOB]: processWelcomeEmailJob,
  "source-guide-generate": processSourceGuideGenerateJob,
  "study-generate": processStudyGenerateJob,
  "table-generate": processTableGenerateJob,
  "source-research": processSourceResearchJob,
  [SKILL_OVERVIEW_GENERATE_JOB]: processSkillOverviewGenerateJob,
  [MCP_README_FETCH_JOB]: (job) => processMcpReadmeFetchJob(job),
  [MCP_OVERVIEW_GENERATE_JOB]: processMcpOverviewGenerateJob,
  [MCP_STDIO_VALIDATE_JOB]: (job) => processMcpStdioValidateJob(job),
  [MCP_SUMMARY_TRANSLATION_JOB]: () => processMcpSummaryTranslationJob(),
};

const skillIngestProcessors: Record<string, JobProcessor> = {
  [SKILL_REGISTRY_INGEST_JOB]: processSkillRegistryIngestJob,
};

const undeclaredJobNames = undeclaredDrainJobNames([
  ...Object.keys(primaryProcessors),
  ...Object.keys(skillIngestProcessors),
]);
if (undeclaredJobNames.length > 0) {
  throw new Error(
    `Jobs with no drain capability in worker/job-drain-capabilities.ts: ${undeclaredJobNames.join(", ")}`,
  );
}

// Tracks which jobs are active so shutdown can interrupt chat turns and
// return rerunnable jobs to the queue at the drain limit.
const drainJobs = createDrainJobRunner({
  capabilityOf: drainCapabilityOf,
  onReturnFailed: (job, error) =>
    logger.error("Job could not be returned to the queue at the drain limit", {
      jobId: job.id ? String(job.id) : "unknown",
      type: job.name,
      error: error.message,
    }),
});

// Deliverable pipelines are capability-owned: the registry discovers them
// from capability manifests (falling back to the builtin module map inside
// the registry). main.ts stays capability-agnostic.
const deliverableRegistry = await buildDeliverableProcessorMap();
const deliverableProcessors: Record<string, JobProcessor> =
  deliverableRegistry.processors;
const deliverableFailureCodes = deliverableRegistry.failureCodes;
logger.info("Registered deliverable pipelines", {
  jobNames: Object.keys(deliverableProcessors),
  source: deliverableRegistry.source,
});

async function runIsolatedJob(
  job: Job<JobPayload>,
  processors: Record<string, JobProcessor>,
) {
  const processor = processors[job.name];
  if (!processor) {
    throw new Error(`Unknown job type: ${job.name}`);
  }
  return drainJobs.run(job, () =>
    runWorkerJobWithIsolation(job, (active) =>
      runMarketAiJob(active, processor),
    ),
  );
}

// After an uncaught exception: stop taking jobs, give the ones in flight a
// bounded time to finish, then exit non-zero for the supervisor to restart the
// worker. Jobs still running at the deadline are redelivered by BullMQ's stall
// handling, which chat runs already fence against. This is only used after an
// uncaught exception; shutdown by signal uses the drain limit instead.
const WORKER_RESTART_DRAIN_TIMEOUT_MS = 30_000;
// Set once the workers exist; a worker that is going away stops reporting
// healthy.
let heartbeat: { stop(): void } | null = null;
let restarting = false;
function restartAfterException() {
  if (restarting) {
    process.exit(1);
  }
  restarting = true;
  heartbeat?.stop();
  logger.error("Worker draining after an uncaught exception, then exiting");
  const deadline = setTimeout(
    () => process.exit(1),
    WORKER_RESTART_DRAIN_TIMEOUT_MS,
  );
  void closeWorkers().finally(() => {
    clearTimeout(deadline);
    process.exit(1);
  });
}

installWorkerProcessErrorGuards({
  persistThreadRunFailure: ({ payload, error }) =>
    failThreadRunAtProcessorBoundary({ payload, error }),
  restartAfterException,
});

// How long a job's Redis lock stays valid without renewal before BullMQ
// declares it stalled and redelivers it. Both workers share this process, so
// CPU-heavy deliverable work can starve the event loop past the 30s default
// and get live jobs mass-redelivered as "stalled". Must
// stay below STALE_ACTIVE_RUN_TIMEOUT_MS (10min) so redelivery happens while
// the run-level heartbeat check can still tell a live execution from a dead
// one.
const WORKER_LOCK_DURATION_MS = 5 * 60_000;

const primaryWorker = new Worker<JobPayload>(
  config.queueName,
  async (job: Job<JobPayload>) => runIsolatedJob(job, primaryProcessors),
  {
    connection: connectionOptions,
    concurrency: config.workerConcurrency,
    lockDuration: WORKER_LOCK_DURATION_MS,
  },
);

const deliverablesWorker = new Worker<JobPayload>(
  config.deliverablesQueueName,
  async (job: Job<JobPayload>) => runIsolatedJob(job, deliverableProcessors),
  {
    connection: connectionOptions,
    concurrency: config.deliverablesWorkerConcurrency,
    lockDuration: WORKER_LOCK_DURATION_MS,
  },
);

// Community-skill ingest has its own queue and a small fixed concurrency: a
// burst of repository imports must not take worker slots from chat turns.
const skillIngestWorker = new Worker<JobPayload>(
  config.skillIngestQueueName,
  async (job: Job<JobPayload>) => runIsolatedJob(job, skillIngestProcessors),
  {
    connection: connectionOptions,
    concurrency: SKILL_INGEST_WORKER_CONCURRENCY,
    lockDuration: WORKER_LOCK_DURATION_MS,
  },
);

function registerWorkerListeners(
  worker: Worker<JobPayload>,
  queueName: string,
) {
  worker.on("active", (job: Job<JobPayload>) => {
    void recordJobAudit(
      buildAuditInputFromJob({
        jobType: job.name,
        queueName,
        data: job.data,
        status: "running",
        attempts: job.attemptsMade + 1,
        startedAt: new Date(),
      }),
    );
  });

  worker.on("completed", (job: Job<JobPayload>, returnvalue: unknown) => {
    logger.info("Job completed", {
      jobId: String(job.id),
      type: job.name,
    });
    void recordJobAudit(
      buildAuditInputFromJob({
        jobType: job.name,
        queueName,
        data: job.data,
        status: "succeeded",
        attempts: job.attemptsMade + 1,
        result: returnvalue,
        startedAt: job.processedOn ? new Date(job.processedOn) : null,
        finishedAt: new Date(),
      }),
    );
  });

  worker.on("failed", (job: Job<JobPayload> | undefined, error: Error) => {
    logger.error("Job failed", buildWorkerJobFailureLog(job, error));
    if (job) {
      void recordJobAudit(
        buildAuditInputFromJob({
          jobType: job.name,
          queueName,
          data: job.data,
          status: "failed",
          attempts: job.attemptsMade + 1,
          error,
          startedAt: job.processedOn ? new Date(job.processedOn) : null,
          finishedAt: new Date(),
        }),
      );
    }
  });

  worker.on("error", (error: Error) => {
    logger.error("Worker runtime error", {
      error: error.message,
      errorName: error.name,
      stack: error.stack,
    });
  });

  worker.on("stalled", (jobId: string) => {
    logger.warn("Job stalled", { jobId });
  });
}

registerWorkerListeners(primaryWorker, config.queueName);
registerWorkerListeners(deliverablesWorker, config.deliverablesQueueName);
registerWorkerListeners(skillIngestWorker, config.skillIngestQueueName);

// Liveness for `launch.js health worker`: the event loop runs this timer and
// every queue worker is still taking jobs. A Redis outage leaves the workers
// running and reconnecting, so it does not fail liveness.
heartbeat = startServiceHeartbeat({
  service: "worker",
  isHealthy: () =>
    [primaryWorker, deliverablesWorker, skillIngestWorker].every((worker) =>
      worker.isRunning(),
    ),
});

// Deliverable jobs that die outside the processor (stalled on worker
// restart/crash, BullMQ-level failures) never reach the host's catch block —
// mark their artifacts failed so they don't stay "running" forever.
deliverablesWorker.on(
  "failed",
  (job: Job<JobPayload> | undefined, error: Error) => {
    if (!job) {
      return;
    }
    void (async () => {
      const [{ failArtifact }, { ArtifactError }] = await Promise.all([
        import("../modules/artifacts/publish"),
        import("@sourceweft/contracts/artifact-errors"),
      ]);
      await handleDeliverableJobFailure({
        jobName: job.name,
        attemptsMade: job.attemptsMade ?? 0,
        maxAttempts: job.opts?.attempts ?? 1,
        data: job.data,
        error,
        failureCodes: deliverableFailureCodes,
        // Same door the in-processor failure path uses. Team/workspace come out
        // of an untyped job payload here and may be absent, which is why the
        // writer's tenancy scoping is optional.
        markFailed: (input) =>
          failArtifact({
            artifactId: input.artifactId,
            context: {
              ...(input.teamId ? { teamId: input.teamId } : {}),
              ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            },
            error: new ArtifactError({
              code: input.errorCode,
              message: input.errorMessage,
            }),
            ...(input.expectedStatuses
              ? { expectedStatuses: input.expectedStatuses }
              : {}),
          }),
      });
    })();
  },
);

// Same boundary for skill ingests: a job that ends without the processor's own
// failure handling must not leave its submission `running`.
skillIngestWorker.on(
  "failed",
  (job: Job<JobPayload> | undefined, error: Error) => {
    if (!job) {
      return;
    }
    void handleSkillIngestJobFailure({
      data: job.data,
      error,
      getState: () => job.getState(),
    });
  },
);

logger.info("Primary worker started", {
  queueName: config.queueName,
  concurrency: config.workerConcurrency,
});
logger.info("Deliverables worker started", {
  queueName: config.deliverablesQueueName,
  concurrency: config.deliverablesWorkerConcurrency,
});
logger.info("Skill ingest worker started", {
  queueName: config.skillIngestQueueName,
  concurrency: SKILL_INGEST_WORKER_CONCURRENCY,
});
void agentSandboxService.logStartupWarning("worker");

// A function declaration on purpose: `restartAfterException` above refers to
// it before the workers exist, and only ever calls it after they do.
function closeWorkers() {
  return Promise.all([
    primaryWorker.close(),
    deliverablesWorker.close(),
    skillIngestWorker.close(),
  ]);
}

// On SIGTERM/SIGINT: stop taking jobs; jobs already running get to finish on
// their own or run until WORKER_SHUTDOWN_DRAIN_SECONDS. At that limit, chat
// turns are interrupted, rerunnable jobs are returned to the queue, and the
// rest ends with the process. A repeated signal is ignored rather than
// restarting the drain: process wrappers (npm, pnpm, tsx) relay the one
// signal they receive, so a single stop can arrive more than once.
const shutdown = createWorkerShutdown({
  closeWorkers,
  drain: workerDrain,
  limitMs: config.workerShutdownDrainSeconds * 1000,
  jobs: drainJobs,
  interruptActiveChatRuns,
  stopHeartbeat: () => heartbeat?.stop(),
  exit: (code) => process.exit(code),
  log: (message, fields) => logger.info(message, fields),
  logError: (message, fields) => logger.error(message, fields),
});

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
