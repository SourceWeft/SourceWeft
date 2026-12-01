import { validateBillingStartup } from "../billing-host/bindings";
import { serve } from "@hono/node-server";
import { config } from "../shared/config";
import { closeDatabase } from "@sourceweft/db";
import { logger } from "../shared/logger";
import {
  ensureModelConfigAvailable,
  modelCatalog,
  syncGlobalModelGatewayConfigAtStartup,
} from "../shared/model-gateway/index";
import { closeQueue } from "../shared/queue";
import { notifyHub } from "../shared/notify-hub";
import { metrics } from "../shared/metrics";
import { createApp } from "./app";
import {
  API_DRAIN_TIMEOUT_MS,
  installApiProcessGuards,
} from "./process-guards";
import { contentSkillsService } from "../modules/skills";
import { agentSandboxService } from "../modules/threads";
import { connectorAdaptersReady } from "../modules/connectors";
import {
  createLocalDeviceGatewayHandler,
  LOCAL_DEVICE_SOCKET_PATH,
} from "../modules/devices/gateway";
import {
  BROWSER_SOCKET_PATH,
  createBrowserGatewayHandler,
} from "../modules/browser/gateway";
import { attachUpgradeRoutes } from "./upgrade";

validateBillingStartup();
await syncGlobalModelGatewayConfigAtStartup({ syncPricing: false });
modelCatalog.startAutoRefresh(config.modelCatalogRefreshIntervalMs);
await ensureModelConfigAvailable();
await contentSkillsService.syncBuiltinCatalog();
// Connectors are contributed by capabilities, so registering them reads
// manifests. Await it before serving so the registry is never consulted empty.
await connectorAdaptersReady();
// Live thread collaboration: start the LISTEN connection before serving so the
// first /room subscriber has a working fan-out. API process only — the worker
// and scheduler publish events but never hold SSE subscribers.
await notifyHub.start();
// Flush a metrics snapshot line periodically (API process only).
metrics.startPeriodicFlush();
const app = createApp();

const httpServer = serve(
  {
    fetch: app.fetch,
    hostname: config.apiHost,
    port: config.apiPort,
  },
  () => {
    logger.info("API server started", {
      host: config.apiHost,
      port: config.apiPort,
    });
    void agentSandboxService.logStartupWarning("api");
  },
);
// One `upgrade` listener routes by path to the local-device and browser
// gateways; neither installs its own, so they cannot destroy each other's
// sockets.
const localGateway = createLocalDeviceGatewayHandler();
const browserGateway = createBrowserGatewayHandler();
attachUpgradeRoutes(httpServer as import("node:http").Server, {
  [LOCAL_DEVICE_SOCKET_PATH]: localGateway.handler,
  [BROWSER_SOCKET_PATH]: browserGateway.handler,
});

/** Stop taking work and release resources. Does not exit — callers decide how. */
async function drain() {
  localGateway.close();
  browserGateway.close();
  logger.info("API shutting down");
  // Refuse new connections first; requests already in flight keep theirs until
  // they finish (or the caller's deadline forces the exit).
  const server = httpServer as import("node:http").Server;
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeIdleConnections?.();
  await closed;
  metrics.stop();
  // Stop the hub (ends its dedicated LISTEN client) before closing the pool.
  await Promise.allSettled([notifyHub.stop(), closeQueue(), closeDatabase()]);
}

async function shutdown() {
  // Chat streams and the collaboration room hold connections open for minutes;
  // waiting for them unbounded would hang a routine deploy. Same deadline the
  // crash path uses.
  await Promise.race([
    drain(),
    new Promise((resolve) => setTimeout(resolve, API_DRAIN_TIMEOUT_MS)),
  ]);
  process.exit(0);
}

installApiProcessGuards({
  logger,
  count: (name) => metrics.inc(name),
  drain,
  exit: (code) => process.exit(code),
});

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
