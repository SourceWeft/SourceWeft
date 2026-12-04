import type { Context, Hono } from "hono";
import {
  adminMetricsCoreResponseSchema,
  type AdminMetricsQuery,
  adminMetricsQuerySchema,
  adminMetricsUsageResponseSchema,
  adminMetricsUsersResponseSchema,
} from "@sourceweft/contracts";
import { getBillingDeploymentCapabilities } from "../../billing-host/bindings";
import {
  getAdminMetricsCore,
  getAdminUserMetrics,
} from "../../modules/admin-metrics/service";
import { getAdminUsageMetrics } from "../../modules/admin-metrics/usage-service";
import { ApiError, ApiResponse } from "../response/api-response";
import { requireSkillMarketAdmin } from "./skills-market-admin";

/** Admin check first, so a stranger learns nothing about the parameters. */
async function readAdminQuery(c: Context): Promise<AdminMetricsQuery> {
  await requireSkillMarketAdmin(c);
  const input = adminMetricsQuerySchema.safeParse(c.req.query());
  if (!input.success) {
    throw ApiError.validation(input.error.flatten() as Record<string, unknown>);
  }
  return input.data;
}

/** How this deployment meters users; `null` when it records nothing. */
function meteringMode(): "shadow" | "enforced" | null {
  const { billing } = getBillingDeploymentCapabilities();
  if (!billing.available) return null;
  return billing.mode === "shadow" || billing.mode === "enforced"
    ? billing.mode
    : null;
}

/**
 * Usage counts for administrators (Issue #828). Admins are the market admins
 * for now; every route checks on its own.
 */
export function registerAdminMetricsRoutes(app: Hono) {
  app.get("/v1/admin/metrics/core", async (c) => {
    const query = await readAdminQuery(c);
    const metrics = await getAdminMetricsCore(query);
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminMetricsCoreResponseSchema.parse(metrics),
    );
  });

  app.get("/v1/admin/metrics/users", async (c) => {
    const query = await readAdminQuery(c);
    const metrics = await getAdminUserMetrics(query);
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminMetricsUsersResponseSchema.parse(metrics),
    );
  });

  app.get("/v1/admin/metrics/usage", async (c) => {
    const query = await readAdminQuery(c);
    const metrics = await getAdminUsageMetrics({
      ...query,
      billingMode: meteringMode(),
    });
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminMetricsUsageResponseSchema.parse(metrics),
    );
  });
}
