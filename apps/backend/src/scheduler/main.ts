import { validateBillingStartup } from "../billing-host/bindings";
import { config } from "../shared/config";
import { logger } from "../shared/logger";
import {
  modelCatalog,
  syncGlobalModelGatewayConfigAtStartup,
} from "../shared/model-gateway/index";
import { closeQueue } from "../shared/queue";
import { opsAlertService } from "../modules/ops";
import { durableChatRunService } from "../modules/threads";
import { agentSandboxService } from "../modules/threads";
import { contentSourceService } from "../modules/sources";
import { resumePausedGuides } from "../modules/sources/guide-service";
import {
  KEEP_ALIVE_INTERVAL_MS,
  refreshIdleConnectorTokens,
  scheduleConnectorSyncs,
} from "./schedules/connectors";
import { connectorAdaptersReady } from "../modules/connectors";
import {
  PERSONAL_DATA_PASS_INTERVAL_MS,
  runConnectorPersonalDataPass,
} from "./schedules/connector-personal-data";
import { scheduleAgentTasks } from "./schedules/agent-tasks";
import { runAssistantTick } from "../modules/assistants";
import {
  GITHUB_REGISTRY_INTERVAL_MS,
  scheduleGithubRegistryEnrichment,
} from "./schedules/github-registry";
import { INDEXNOW_INTERVAL_MS, scheduleIndexNow } from "./schedules/indexnow";
import { scheduleMarketFederation } from "./schedules/market-federation";
import { scheduleMcpOverviews } from "./schedules/mcp-overview";
import { scheduleMcpSummaryTranslations } from "./schedules/mcp-summary-translation";
import {
  MEMORY_EXTRACTION_SCHEDULE_INTERVAL_MS,
  runMemoryExtractionTick,
} from "./schedules/memory-extraction";
import {
  MCP_README_SCHEDULE_INTERVAL_MS,
  scheduleMcpReadmeFetches,
} from "./schedules/mcp-readme";
import {
  MCP_STDIO_SCHEDULE_INTERVAL_MS,
  scheduleMcpStdioValidations,
} from "./schedules/mcp-stdio-validation";
import {
  scheduleSkillMarketUpkeep,
  SKILL_MARKET_INTERVAL_MS,
} from "./schedules/skill-market";
import {
  reconcileBillingSchedule as reconcileTeamSubscriptionsSchedule,
  billingSchedulesEnabled,
} from "../billing-host/bindings";
import { scheduleSyncModelPricing } from "./schedules/sync-model-pricing";
import { startServiceHeartbeat } from "../shared/service-heartbeat";

validateBillingStartup();
await syncGlobalModelGatewayConfigAtStartup();
modelCatalog.startAutoRefresh(config.modelCatalogRefreshIntervalMs);
// Importing the connector module starts registration; await it so a malformed
// connector setting stops this process too, as it does the api and worker.
await connectorAdaptersReady();

let tickInFlight = false;
let tickStartedAt = 0;
// A tick that has not returned in this long is stuck; the scheduler then stops
// reporting healthy (see the heartbeat below).
const STUCK_TICK_MS = 10 * 60_000;

async function tick() {
  if (tickInFlight) {
    logger.warn(
      "Scheduler tick skipped because previous tick is still running",
    );
    return;
  }

  tickInFlight = true;
  tickStartedAt = Date.now();
  try {
    const jobs: Array<Promise<unknown>> = [];

    if (billingSchedulesEnabled) {
      jobs.push(reconcileTeamSubscriptionsSchedule());
    }

    jobs.push(scheduleConnectorSyncs());
    // Scheduled tasks: due slots become chat runs, ended runs are settled.
    jobs.push(scheduleAgentTasks());
    // Workspace assistants: settle ended Router/worker runs, start worker
    // runs for tickets and the Router on its next batch.
    jobs.push(runAssistantTick());
    jobs.push(durableChatRunService.expireWaitingApprovals());
    jobs.push(durableChatRunService.failStaleActiveRuns());
    jobs.push(agentSandboxService.cleanupExpiredSandboxes());
    jobs.push(agentSandboxService.cleanupStaleSandboxOperations());
    // Direct uploads have no request to fail when a client walks away, so the
    // reserved rows are reconciled here instead of in a catch block.
    jobs.push(contentSourceService.failStaleSourceUploads());
    // Guides paused for credits or a payer, or whose job was lost, run again.
    jobs.push(resumePausedGuides());

    if (jobs.length === 0) {
      return;
    }

    const settled = await Promise.allSettled(jobs);
    for (const item of settled) {
      if (item.status === "rejected") {
        const message =
          item.reason instanceof Error
            ? item.reason.message
            : String(item.reason);
        logger.error("Scheduler task failed", { message });

        try {
          await opsAlertService.trigger({
            alertKey: "scheduler:tick:failure",
            level: "error",
            source: "scheduler",
            title: "Scheduler tick failure",
            message,
            metadata: {
              intervalMs: config.schedulerIntervalMs,
            },
          });
        } catch (alertError) {
          logger.error("Failed to emit scheduler failure alert", {
            message,
            error:
              alertError instanceof Error
                ? alertError.message
                : String(alertError),
          });
        }
      }
    }
  } finally {
    tickInFlight = false;
  }
}

async function scheduleModelPricingSyncTick() {
  try {
    await scheduleSyncModelPricing();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to schedule model pricing sync job", { message });
  }
}

async function marketFederationTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleMarketFederation();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to run market federation sync", { message });
  }
}

// The MCP catalog's README queue runs on its own, shorter interval than the
// federation sync: a batch at a time, so the catalog is covered in hours
// rather than one batch per federation run.
async function mcpReadmeTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleMcpReadmeFetches();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to queue MCP README fetches", { message });
  }
}

// MCP AI overviews: a batch per run on their own interval, only while the
// system model is ready. A version becomes a candidate once its README
// settles (the README tick above), so no other coupling is needed.
async function mcpOverviewTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleMcpOverviews();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to queue MCP overviews", { message });
  }
  // Entries without an overview get a Chinese summary instead, on the same
  // pace.
  try {
    await scheduleMcpSummaryTranslations();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to queue MCP summary translation", { message });
  }
}

// Stdio package validation: a small batch per run, paced over days, only
// where a sandbox runtime is enabled; the worker starts the packages.
async function mcpStdioValidationTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleMcpStdioValidations();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to queue MCP stdio validations", { message });
  }
}

// The GitHub MCP Registry enrichment: once a day (and at start), a handful
// of anonymous requests that annotate federated entries with what GitHub
// knows about their repositories.
async function githubRegistryTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleGithubRegistryEnrichment();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to run GitHub MCP Registry enrichment", { message });
  }
}

async function skillMarketTick() {
  if (!config.market.enabled) {
    return;
  }
  try {
    await scheduleSkillMarketUpkeep();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to run skill market upkeep", { message });
  }
}

// IndexNow: once an hour, tell search engines which public pages changed.
async function indexNowTick() {
  if (!config.indexNow.enabled) {
    return;
  }
  try {
    await scheduleIndexNow();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("IndexNow pass failed", { message });
  }
}

// Automatic memory extraction: queue idle threads with new user messages, then
// purge old soft-deleted memories and call records. Steps isolate their own
// failures; the worker does the model call.
async function memoryExtractionTick() {
  await runMemoryExtractionTick();
}

void tick();
const timer = setInterval(() => {
  void tick();
}, config.schedulerIntervalMs);

const modelPricingSyncTimer = setInterval(() => {
  void scheduleModelPricingSyncTick();
}, config.modelPricingSyncIntervalMs);

void marketFederationTick();
const marketFederationTimer = setInterval(() => {
  void marketFederationTick();
}, config.market.federationIntervalMs);

void mcpReadmeTick();
const mcpReadmeTimer = setInterval(() => {
  void mcpReadmeTick();
}, MCP_README_SCHEDULE_INTERVAL_MS);

void memoryExtractionTick();
const memoryExtractionTimer = setInterval(() => {
  void memoryExtractionTick();
}, MEMORY_EXTRACTION_SCHEDULE_INTERVAL_MS);

void mcpOverviewTick();
const mcpOverviewTimer = setInterval(() => {
  void mcpOverviewTick();
}, config.market.overviewIntervalMs);

void mcpStdioValidationTick();
const mcpStdioValidationTimer = setInterval(() => {
  void mcpStdioValidationTick();
}, MCP_STDIO_SCHEDULE_INTERVAL_MS);

void skillMarketTick();
const skillMarketTimer = setInterval(() => {
  void skillMarketTick();
}, SKILL_MARKET_INTERVAL_MS);

void githubRegistryTick();
const githubRegistryTimer = setInterval(() => {
  void githubRegistryTick();
}, GITHUB_REGISTRY_INTERVAL_MS);

void indexNowTick();
const indexNowTimer = setInterval(() => {
  void indexNowTick();
}, INDEXNOW_INTERVAL_MS);

// OAuth keep-alive refreshes a batch of idle connector accounts so their
// refresh token does not silently expire from disuse. It is not pushed into
// `tick`'s jobs: one pass over a full batch against a slow provider can
// legitimately run far longer than tick's STUCK_TICK_MS budget, which would
// make the scheduler report itself unhealthy. It runs on its own timer
// instead and guards itself against overlapping passes (see
// `refreshIdleConnectorTokens`).
void refreshIdleConnectorTokens();
const connectorTokenKeepAliveTimer = setInterval(() => {
  void refreshIdleConnectorTokens();
}, KEEP_ALIVE_INTERVAL_MS);

// The personal data pass reports connected provider accounts and reconciles
// what the provider says changed. Like the keep-alive it is outside `tick`: a
// pass over many accounts against a slow provider can outlast tick's
// STUCK_TICK_MS budget and make the scheduler report itself unhealthy. It runs
// on its own timer and guards itself against overlap.
void runConnectorPersonalDataPass();
const connectorPersonalDataTimer = setInterval(() => {
  void runConnectorPersonalDataPass();
}, PERSONAL_DATA_PASS_INTERVAL_MS);

// Liveness for `launch.js health scheduler`: the event loop runs this timer
// and no tick is stuck. A tick that is slow because a dependency is down still
// ends within STUCK_TICK_MS through its own timeouts.
const heartbeat = startServiceHeartbeat({
  service: "scheduler",
  isHealthy: () => !tickInFlight || Date.now() - tickStartedAt < STUCK_TICK_MS,
});

logger.info("Scheduler started", {
  intervalMs: config.schedulerIntervalMs,
  modelPricingSyncIntervalMs: config.modelPricingSyncIntervalMs,
  billingReconcileEnabled: billingSchedulesEnabled,
});
void agentSandboxService.logStartupWarning("scheduler");

async function shutdown() {
  heartbeat.stop();
  clearInterval(timer);
  clearInterval(modelPricingSyncTimer);
  clearInterval(marketFederationTimer);
  clearInterval(mcpReadmeTimer);
  clearInterval(memoryExtractionTimer);
  clearInterval(mcpOverviewTimer);
  clearInterval(mcpStdioValidationTimer);
  clearInterval(skillMarketTimer);
  clearInterval(githubRegistryTimer);
  clearInterval(indexNowTimer);
  clearInterval(connectorTokenKeepAliveTimer);
  clearInterval(connectorPersonalDataTimer);
  logger.info("Scheduler shutting down");
  await closeQueue();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
