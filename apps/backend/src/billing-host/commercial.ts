// Commercial module host adapter; subject to enterprise/LICENSE.
import "dotenv/config";
import type { Hono } from "hono";
import type {
  BillingRuntime,
  BillingOrganizationHooks,
} from "@sourceweft/contracts/billing-runtime";
import type { DeploymentCapabilities } from "@sourceweft/contracts/deployment-capabilities";
import {
  createBilling,
  type BillingAlertSink,
} from "@sourceweft/billing/server";
import { PostgresBillingStore } from "@sourceweft/billing/postgres";
import {
  findIgnoredLegacyBillingEnv,
  readBillingConfig,
  validateBillingConfiguration,
} from "@sourceweft/billing/config";
import { toDisplayCatalog } from "@sourceweft/billing/billing-catalog-schema";
import {
  createCreemReversalSync,
  createCreemSubscriptionSync,
  createCreemClient,
  createCreemWebhookHandler,
  listCatalogCreemProducts,
  monitorCreemCatalogPrices,
  monitorStrandedCreemReceipts,
} from "@sourceweft/billing/integrations/creem";
import { createBillingHttpRoutes } from "@sourceweft/billing/integrations/http";
import {
  PostgresWaffoStateStore,
  WaffoWebhookService,
  registerWaffoWebhook,
} from "@sourceweft/billing/integrations/waffo";
import {
  StripeBillingProvider,
  StripeWebhookService,
  PostgresStripeInboxStore,
  registerStripeWebhook,
} from "@sourceweft/billing/integrations/stripe";
import {
  AppleSubscriptionService,
  AppStoreGateway,
  PostgresAppleStateStore,
  registerApplePurchaseRoutes,
  registerAppleWebhook,
} from "@sourceweft/billing/integrations/apple";
import { waffoCatalogProducts } from "@sourceweft/billing/waffo-setup";
import { createBillingSchedule } from "@sourceweft/billing/integrations/jobs";
import { database } from "@sourceweft/db";
import { config } from "../shared/config";
import { logger } from "../shared/logger";
import { createSourceweftOrganizationMetadata } from "../modules/auth/organization-metadata";
import { createBillingMembershipSource } from "./membership-source";
import { loadBillingCatalog } from "./catalog-file";
import type { BillingHttpHost } from "./http-host";
import type { CheckResult } from "../checks/types";
const loadedCatalog = loadBillingCatalog();
const billingConfig = readBillingConfig(
  process.env,
  config.auth.webBaseUrl,
  loadedCatalog.catalog,
);
// A mounted file that is missing falls back to the shipped one, so make the
// file in use and its key numbers visible at every start.
logger.info("Billing catalog loaded", {
  filePath: loadedCatalog.filePath,
  fingerprint: loadedCatalog.fingerprint,
  creditUnitUsd: billingConfig.creditUnitUsd,
  markupRate: billingConfig.defaultMarkupRate,
  proPriceCents: billingConfig.catalog.individualProMonthlyAmountCents,
  proCredits: billingConfig.planQuotas.individual_pro.monthlyCreditsGrant,
});
for (const name of findIgnoredLegacyBillingEnv(process.env)) {
  logger.warn(
    "Ignoring a retired billing environment variable; edit the billing catalog file instead",
    { name },
  );
}
const alerts: BillingAlertSink = {
  async trigger(input) {
    return (await import("../modules/ops")).opsAlertService.trigger(input);
  },
  async resolve(key) {
    return (await import("../modules/ops")).opsAlertService.resolve(key);
  },
};
const store = new PostgresBillingStore(
  database,
  createBillingMembershipSource(database),
);
const waffoState = new PostgresWaffoStateStore(database);
let instance: ReturnType<typeof createBilling> | undefined;
function billing() {
  if (!instance) {
    validateBillingConfiguration(billingConfig);
    instance = createBilling({
      config: billingConfig,
      store,
      waffoState,
      alerts,
      host: {
        logger,
        organizationMetadata: createSourceweftOrganizationMetadata,
        async createTeamOrganization(input) {
          return (
            await import("../modules/workspace")
          ).workspaceService.createTeamOrganization(input);
        },
        async ensureMembershipWorkspace(input) {
          return (
            await import("../modules/workspace")
          ).workspaceService.ensureMembershipWorkspace(input);
        },
      },
    });
  }
  return instance;
}
export const billingRuntime: BillingRuntime = {
  getExecutionState: (...args) => billing().runtime.getExecutionState(...args),
  settleModelUsage: (...args) => billing().runtime.settleModelUsage(...args),
  meterIngestion: (...args) => billing().runtime.meterIngestion(...args),
  getScheduledTaskLimits: (...args) =>
    billing().runtime.getScheduledTaskLimits(...args),
  reconcileProviderCost: (...args) =>
    billing().runtime.reconcileProviderCost(...args),
};
export const billingOrganizationHooks: BillingOrganizationHooks = {
  provisionAccount: (...args) =>
    billing().organizationHooks.provisionAccount(...args),
  beforeAddMember: (...args) =>
    billing().organizationHooks.beforeAddMember(...args),
  beforeInviteMember: (...args) =>
    billing().organizationHooks.beforeInviteMember(...args),
  beforeAcceptInvitation: (...args) =>
    billing().organizationHooks.beforeAcceptInvitation(...args),
};
const sync: ReturnType<typeof createCreemSubscriptionSync> = (...args) =>
  createCreemSubscriptionSync({
    billing: billing().service,
    alerts,
    config: billingConfig,
    logger,
  })(...args);
const reversalSync: ReturnType<typeof createCreemReversalSync> = (...args) =>
  createCreemReversalSync({
    billing: billing().service,
    logger,
  })(...args);
export const handleBillingAuthRequest = createCreemWebhookHandler({
  config: billingConfig,
  logger,
  sync,
  reversalSync,
});
let waffoInbox: WaffoWebhookService | undefined;
function waffo() {
  return (waffoInbox ??= new WaffoWebhookService({
    config: billingConfig,
    state: waffoState,
    store,
    billing: billing().service,
    logger,
  }));
}
let stripeInbox: StripeWebhookService | undefined;
function stripe() {
  return (stripeInbox ??= new StripeWebhookService({
    config: billingConfig,
    provider: new StripeBillingProvider(billingConfig),
    state: new PostgresStripeInboxStore(database),
    store,
    billing: billing().service,
    logger,
  }));
}
let appleSubscriptions: AppleSubscriptionService | undefined;
/** Runs beside the checkout provider; null until the billing catalog has Apple. */
function apple() {
  if (!billingConfig.apple) return null;
  return (appleSubscriptions ??= new AppleSubscriptionService({
    config: billingConfig.apple,
    gateway: new AppStoreGateway(billingConfig.apple),
    state: new PostgresAppleStateStore(database),
    store,
    billing: billing().service,
    alerts,
    logger,
  }));
}
export function registerBillingHttpRoutes(app: Hono, host: BillingHttpHost) {
  createBillingHttpRoutes(billing().service, host)(app);
  if (billingConfig.provider === "waffo") registerWaffoWebhook(app, waffo());
  if (billingConfig.provider === "stripe") registerStripeWebhook(app, stripe());
  const appleService = apple();
  if (appleService) {
    registerApplePurchaseRoutes(app, appleService, host);
    registerAppleWebhook(app, appleService);
  }
}
export const billingSchedulesEnabled =
  ["waffo", "stripe", "creem"].includes(billingConfig.provider) ||
  Boolean(billingConfig.apple) ||
  billingConfig.reconcileEnabled;
// Creem charges its own product price; flag drift from the catalog without
// ever blocking checkout or the rest of the schedule.
async function checkCreemCatalogPrices() {
  if (!billingConfig.creem.apiKey) return;
  try {
    const creem = createCreemClient({
      apiKey: billingConfig.creem.apiKey,
      testMode: billingConfig.creem.testMode,
    });
    await monitorCreemCatalogPrices({
      products: listCatalogCreemProducts(billingConfig),
      getProduct: async (productId) => {
        const product = await creem.products.get(productId);
        return { price: product.price, currency: product.currency };
      },
      alerts,
      logger,
    });
  } catch (error) {
    logger.error("Creem catalog price check failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
export async function reconcileBillingSchedule() {
  if (billingConfig.provider === "waffo") await waffo().drain();
  if (billingConfig.provider === "stripe") await stripe().drain();
  if (billingConfig.provider === "creem") {
    await monitorStrandedCreemReceipts({ store, alerts, logger });
    await checkCreemCatalogPrices();
  }
  await apple()?.drain();
  if (billingConfig.reconcileEnabled)
    return createBillingSchedule(billing().service, alerts, logger)();
}
export function getBillingDeploymentCapabilities(): DeploymentCapabilities {
  const checkout =
    billingConfig.saasEnabled &&
    ["creem", "waffo", "stripe"].includes(billingConfig.provider);
  return {
    edition: "commercial",
    billingRuntimeApiVersion: 1,
    billing: {
      available: true,
      provider: billingConfig.provider,
      paymentEnvironment:
        billingConfig.provider === "waffo"
          ? billingConfig.waffo.environment
          : billingConfig.provider === "stripe"
            ? billingConfig.stripe.testMode
              ? "test"
              : "prod"
            : billingConfig.provider === "creem"
              ? billingConfig.creem.testMode
                ? "test"
                : "prod"
              : undefined,
      mode: billingConfig.mode,
      ...(billingConfig.apple
        ? {
            applePurchases: {
              productIds: { ...billingConfig.apple.proProductIds },
            },
          }
        : {}),
      catalog: toDisplayCatalog(loadedCatalog.catalog),
      checkout,
      teamSubscriptions: checkout && billingConfig.teamBillingEnabled,
      topup:
        checkout &&
        Boolean(
          ["waffo", "stripe"].includes(billingConfig.provider) ||
          billingConfig.creem.creditTopupProductId ||
          billingConfig.creem.pageTopupProductId,
        ),
    },
  };
}
export async function runBillingCatalogCheck(): Promise<CheckResult> {
  validateBillingConfiguration(billingConfig);
  if (billingConfig.provider === "waffo") {
    const settings = await waffoState.getSettings(
      billingConfig.waffo.merchantId,
      billingConfig.waffo.environment,
    );
    const missing = waffoCatalogProducts(billingConfig)
      .map((product) => product.key)
      .filter((key) => !settings?.products[key]);
    if (missing.length)
      return {
        name: "billing-catalog",
        status: "error",
        message: "Waffo catalog setup is incomplete.",
        details: { missingProducts: missing },
        hints: ["Run the commercial waffo:setup command."],
        durationMs: 0,
      };
  }
  return {
    name: "billing-catalog",
    status: "ok",
    message: "Billing catalog is valid.",
    durationMs: 0,
  };
}

export function validateBillingStartup() {
  validateBillingConfiguration(billingConfig);
}
