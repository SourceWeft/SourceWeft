import {
  ADMIN_METRICS_DEFAULT_DAYS,
  ADMIN_METRICS_RANGES,
  type AdminMetricsCoreResponse,
  type AdminMetricsDays,
  type AdminMetricsUsageResponse,
  type AdminMetricsUsersResponse,
} from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import { apiBaseUrl } from "./api-base-url";

const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

/** The viewer's time zone: the metrics split days where they do. */
function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function metricsQuery(days: AdminMetricsDays) {
  return new URLSearchParams({
    days: String(days),
    timeZone: viewerTimeZone(),
  }).toString();
}

/** The headline usage numbers. 403 to anyone who is not an admin. */
export function getAdminMetricsCore(days: AdminMetricsDays) {
  return http.get<AdminMetricsCoreResponse>(
    `/v1/admin/metrics/core?${metricsQuery(days)}`,
  );
}

/** The users-and-conversations dashboard. 403 to anyone who is not an admin. */
export function getAdminUserMetrics(days: AdminMetricsDays) {
  return http.get<AdminMetricsUsersResponse>(
    `/v1/admin/metrics/users?${metricsQuery(days)}`,
  );
}

/** The usage-and-cost dashboard. 403 to anyone who is not an admin. */
export function getAdminUsageMetrics(days: AdminMetricsDays) {
  return http.get<AdminMetricsUsageResponse>(
    `/v1/admin/metrics/usage?${metricsQuery(days)}`,
  );
}

/** The range an address asks for; anything unknown is the default. */
export function parseMetricsDays(value: string | null): AdminMetricsDays {
  return (
    ADMIN_METRICS_RANGES.find((days) => String(days) === value) ??
    ADMIN_METRICS_DEFAULT_DAYS
  );
}
