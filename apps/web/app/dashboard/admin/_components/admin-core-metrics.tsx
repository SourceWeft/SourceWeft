"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  ADMIN_METRICS_DEFAULT_DAYS,
  type AdminMetricsCoreResponse,
} from "@sourceweft/contracts";

import { getAdminMetricsCore } from "../../../../lib/admin-metrics";
import { MetricCard, useMetricChanges, useMetricFormats } from "./metric-card";
import { AdminError, AdminLoading } from "./admin-ui";

export const ADMIN_USER_METRICS_HREF = "/dashboard/admin/data/users";

/**
 * The headline usage numbers on the admin home page, from the same calculation
 * as the dashboard they lead to.
 */
export function AdminCoreMetrics({ revision = 0 }: { revision?: number }) {
  const t = useTranslations("dashboardAdmin.metrics");
  const format = useMetricFormats();
  const change = useMetricChanges();
  const [result, setResult] = React.useState<
    AdminMetricsCoreResponse | "failed" | null
  >(null);

  React.useEffect(() => {
    let cancelled = false;
    setResult(null);
    void getAdminMetricsCore(ADMIN_METRICS_DEFAULT_DAYS)
      .then((response) => {
        if (!cancelled) setResult(response);
      })
      .catch(() => {
        if (!cancelled) setResult("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [revision]);

  return (
    <section aria-label={t("overviewTitle")} className="mt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">
          {t("overviewTitle")}
        </h2>
        <Link
          className="inline-flex items-center gap-1 text-sm hover:underline"
          href={ADMIN_USER_METRICS_HREF}
        >
          {t("openDashboard")}
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      </div>
      {result === "failed" ? (
        <AdminError className="mt-3">{t("loadFailed")}</AdminError>
      ) : !result ? (
        <AdminLoading>{t("loading")}</AdminLoading>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            change={change.relative(result.core.dau)}
            label={t("dauYesterday")}
            testId="overview-dau"
            value={format.count(result.core.dau.current)}
          />
          <MetricCard
            change={change.relative(result.core.mau)}
            label={t("mau")}
            note={t("mauNote")}
            value={format.count(result.core.mau.current)}
          />
          <MetricCard
            change={change.relative(result.core.signups)}
            label={t("signups")}
            note={t("lastDays", { count: result.range.days })}
            value={format.count(result.core.signups.current)}
          />
          <MetricCard
            change={change.relative(result.core.newConversations)}
            label={t("newConversations")}
            note={t("lastDays", { count: result.range.days })}
            value={format.count(result.core.newConversations.current)}
          />
        </div>
      )}
    </section>
  );
}
