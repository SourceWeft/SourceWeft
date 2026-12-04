import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { Hono } from "hono";
import { createApiCors } from "./middleware/cors";
import { auth } from "../modules/auth";
import {
  handleBillingAuthRequest,
  getBillingDeploymentCapabilities,
} from "../billing-host/bindings";
import { config } from "../shared/config";
import {
  ACCOUNT_SUSPENDED_CODE,
  isUserSuspended,
} from "../modules/user-suspension/store";
import { ACCOUNT_SUSPENDED_MESSAGE } from "../modules/auth/auth-error-i18n";
import { logApiError } from "./response/log-api-error";
import { ApiError, ApiResponse, toApiError } from "./response/api-response";
import { performanceLoggingMiddleware } from "./middleware/performance-logging";
import { securityHeadersMiddleware } from "./middleware/security-headers";
import { workspaceRoleGuard } from "./middleware/workspace-role";
import { registerAuthAppleRoutes } from "./routes/auth-apple";
import { registerAuthMetaRoutes } from "./routes/auth-meta";
import { registerBillingRoutes } from "./routes/billing";
import { registerBrowserDeviceRoutes } from "./routes/browser-devices";
import { registerContentRoutes } from "./routes/content";
import { registerConnectorOAuthRoutes } from "./routes/connectors-oauth";
import { registerConnectorWebhookRoutes } from "./routes/connectors-webhooks";
import { registerDashboardRoutes } from "./routes/dashboard";
import { registerLocalDeviceRoutes } from "./routes/local-devices";
import { registerLocalNetworkRoutes } from "./routes/local-network";
import { healthResponse } from "./routes/health";
import { registerHealthReadyRoute } from "./routes/health-ready";
import { registerJobRoutes } from "./routes/jobs";
import { registerPublicShareRoutes } from "./routes/public-shares";
import { registerIndexNowRoutes } from "./routes/indexnow";
import { registerSitemapRoutes } from "./routes/sitemaps";
import { registerMarketRoutes } from "./routes/market";
import { registerMarketClaimRoutes } from "./routes/market-claims";
import { registerSkillPublicRoutes } from "./routes/skills-public";
import { registerSkillRegistryAdminRoutes } from "./routes/skills-registry";
import { registerSkillMarketAdminRoutes } from "./routes/skills-market-admin";
import { registerSkillCollectionAdminRoutes } from "./routes/skills-collections-admin";
import { registerBlogAdminRoutes } from "./routes/blog-admin";
import { registerAdminMetricsRoutes } from "./routes/admin-metrics";
import { registerAdminOverviewRoutes } from "./routes/admin-overview";
import { registerAdminUserRoutes } from "./routes/admin-users";
import { registerSkillReportRoutes } from "./routes/skills-reports";
import { registerSkillReviewRoutes } from "./routes/skills-reviews";
import { registerSkillOverviewRoutes } from "./routes/skills-overviews";
import { registerSkillRunStatsRoutes } from "./routes/skills-run-stats";
import { registerTeamLlmObservabilityRoutes } from "./routes/llm-observability";
import { registerUserSettingsRoutes } from "./routes/user-settings";
import { registerWorkspaceRoutes } from "./routes/workspace";
import { withBetterAuthClientIp } from "./better-auth-request";

export function createApp() {
  const app = new Hono();

  // First, so it wraps every response below, including not-found and error
  // responses and the auth handler's.
  app.use("*", securityHeadersMiddleware);
  app.use("*", createApiCors(config.auth.trustedOrigins));

  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const authRequest = withBetterAuthClientIp(c);

    // Backstop for a user suspended AFTER signing in: their `session` row stays
    // usable until suspension revokes it, and a request already carrying the
    // session cookie (or a Better Auth bearer that resolves to that session)
    // would otherwise reach the auth handler. `getSession` resolves only that
    // session — not the extension/MCP OAuth access tokens, which are used on
    // other routes and are torn down by the suspension's own revoke step. Refuse
    // every authenticated `/api/auth/*` call with 403 ACCOUNT_SUSPENDED — except
    // `/api/auth/sign-out`, which must still clear the cookie.
    // `session.create.before` already blocks NEW sessions; this closes the ones
    // already open (Issue #783). A failing suspension lookup throws, which
    // refuses the request — it never admits.
    const pathname = new URL(c.req.url).pathname;
    const carriesCredential =
      c.req.raw.headers.has("cookie") ||
      c.req.raw.headers.has("authorization");
    if (carriesCredential && pathname !== "/api/auth/sign-out") {
      const existing = await auth.api.getSession({
        headers: c.req.raw.headers,
        query: { disableRefresh: true },
      });
      if (existing && (await isUserSuspended(existing.user.id))) {
        return c.json(
          { code: ACCOUNT_SUSPENDED_CODE, message: ACCOUNT_SUSPENDED_MESSAGE },
          403,
        );
      }
    }

    if (c.req.method === "POST") {
      const scheduledCancelResponse = await handleBillingAuthRequest(
        authRequest.clone(),
      );
      if (scheduledCancelResponse) {
        return scheduledCancelResponse;
      }
    }

    return auth.handler(authRequest);
  });

  app.get("/.well-known/oauth-authorization-server/api/auth", (c) =>
    oauthProviderAuthServerMetadata(auth)(withBetterAuthClientIp(c)),
  );

  app.get("/.well-known/openid-configuration", (c) =>
    oauthProviderOpenIdConfigMetadata(auth)(withBetterAuthClientIp(c)),
  );

  app.get("/v1/health", (c) => {
    return ApiResponse.success(c, healthResponse(), 200);
  });
  registerHealthReadyRoute(app);

  app.use("/v1/*", performanceLoggingMiddleware);

  // Must be registered before any workspace-scoped handler: Hono composes
  // middleware and handlers in registration order, so a guard added after a
  // route would never wrap it. Two patterns because `/*` does not stand in for
  // the bare workspace path that the rename endpoint uses.
  app.use("/v1/workspaces/:workspaceId", workspaceRoleGuard);
  app.use("/v1/workspaces/:workspaceId/*", workspaceRoleGuard);

  registerAuthMetaRoutes(app);
  registerAuthAppleRoutes(app);
  registerLocalDeviceRoutes(app);
  registerLocalNetworkRoutes(app);
  registerBrowserDeviceRoutes(app);
  registerConnectorOAuthRoutes(app);
  registerConnectorWebhookRoutes(app);
  registerWorkspaceRoutes(app);
  registerDashboardRoutes(app);
  registerUserSettingsRoutes(app);
  app.get("/v1/deployment/capabilities", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(getBillingDeploymentCapabilities());
  });
  registerBillingRoutes(app);
  registerContentRoutes(app);
  registerMarketRoutes(app);
  registerMarketClaimRoutes(app);
  registerSitemapRoutes(app);
  registerIndexNowRoutes(app);
  registerSkillRegistryAdminRoutes(app);
  registerSkillMarketAdminRoutes(app);
  registerSkillCollectionAdminRoutes(app);
  registerBlogAdminRoutes(app);
  registerAdminMetricsRoutes(app);
  registerAdminOverviewRoutes(app);
  registerAdminUserRoutes(app);
  registerSkillReportRoutes(app);
  registerSkillReviewRoutes(app);
  registerSkillOverviewRoutes(app);
  registerSkillRunStatsRoutes(app);
  registerSkillPublicRoutes(app);
  registerJobRoutes(app);
  registerPublicShareRoutes(app);
  registerTeamLlmObservabilityRoutes(app);
  // Internal, guarded, flag-gated: background delegate runs endpoint. No-op when
  // async subagents are disabled.

  app.notFound((c) => ApiResponse.error(c, ApiError.notFound()));

  app.onError((error, c) => {
    const apiError = toApiError(error);
    logApiError({
      method: c.req.method,
      pathname: new URL(c.req.url).pathname,
      userAgent: c.req.header("user-agent"),
      apiError,
      error,
    });
    return ApiResponse.error(c, apiError);
  });

  return app;
}
