"use client";

import * as React from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { AdminMetricsUsageResponse } from "@sourceweft/contracts";

import { getAdminUsageMetrics } from "../../../../../../lib/admin-metrics";
import {
  MetricCard,
  useMetricChanges,
  useMetricFormats,
} from "../../../_components/metric-card";
import { MetricDefinitions, MetricsPage } from "../../_components/metrics-page";
import {
  BarList,
  MetricSection,
  MetricTable,
  Panel,
} from "../../_components/panels";
import { TrendChart } from "../../_components/trend-chart";

/**
 * Model usage and cost (Issue #828), as recorded call by call. Administrators
 * are included; calls on a user's own key cost the platform nothing.
 */
export function UsageMetrics() {
  const t = useTranslations("dashboardAdmin.metrics");
  return (
    <MetricsPage
      description={t("usage.description")}
      load={getAdminUsageMetrics}
      period={(range) => t("usage.period", range)}
      title={t("usage.title")}
    >
      {(data) => <Dashboard data={data} />}
    </MetricsPage>
  );
}

function useUsageFormats() {
  const locale = useLocale();
  return React.useMemo(() => {
    // Single calls cost fractions of a cent, so small sums keep more digits.
    const dollars = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
    });
    const cents = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 4,
    });
    const compact = new Intl.NumberFormat(locale, {
      notation: "compact",
      maximumFractionDigits: 1,
    });
    const seconds = new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "second",
      unitDisplay: "narrow",
      maximumFractionDigits: 1,
    });
    return {
      usd: (value: number) =>
        value !== 0 && Math.abs(value) < 1
          ? cents.format(value)
          : dollars.format(value),
      tokens: (value: number) => compact.format(value),
      latency: (milliseconds: number | null) =>
        milliseconds === null ? "—" : seconds.format(milliseconds / 1000),
    };
  }, [locale]);
}

type CallGroup = AdminMetricsUsageResponse["providers"][number];
type Grouped = Omit<CallGroup, "provider"> & {
  key: string;
  name: React.ReactNode;
};

function Dashboard({ data }: { data: AdminMetricsUsageResponse }) {
  const t = useTranslations("dashboardAdmin.metrics");
  const format = useMetricFormats();
  const money = useUsageFormats();
  const change = useMetricChanges();
  const { totals, costBasis, billing, otherModels } = data;
  const { days } = data.range;
  const spent = totals.costUsd.current;

  const charts = React.useMemo(
    () => ({
      dates: data.daily.map((day) => day.date),
      cost: [
        {
          label: t("usage.cost"),
          values: data.daily.map((day) => day.costUsd),
        },
      ],
      calls: [
        { label: t("usage.calls"), values: data.daily.map((day) => day.calls) },
        {
          label: t("usage.failedCalls"),
          values: data.daily.map((day) => day.failedCalls),
        },
      ],
    }),
    [data, t],
  );

  const unknown = (value: string | null) => value ?? t("usage.unrecorded");
  const share = (value: number) =>
    spent === 0 ? "—" : format.percent.format(value / spent);

  const groupTable = (label: string, first: string, groups: Grouped[]) =>
    groups.length === 0 ? (
      <p className="text-sm text-muted-foreground">{t("usage.noCalls")}</p>
    ) : (
      <MetricTable
        headers={[
          first,
          t("usage.cost"),
          t("usage.costShare"),
          t("usage.calls"),
          t("usage.failedShare"),
          t("usage.p50"),
          t("usage.p95"),
          t("usage.missing"),
          t("usage.inputTokens"),
          t("usage.outputTokens"),
        ]}
        label={label}
        rows={groups.map((group) => ({
          key: group.key,
          cells: [
            group.name,
            money.usd(group.costUsd),
            share(group.costUsd),
            format.count(group.calls),
            format.ratio(group.failedShare),
            money.latency(group.p50LatencyMs),
            money.latency(group.p95LatencyMs),
            format.count(group.missingCostCalls),
            money.tokens(group.inputTokens),
            money.tokens(group.outputTokens),
          ],
        }))}
      />
    );

  const basis = [
    ["reported", costBasis.reportedUsd],
    ["estimated", costBasis.estimatedUsd],
    ["unconfirmed", costBasis.unconfirmedUsd],
  ] as const;

  return (
    <div className="mt-8 flex flex-col gap-10">
      <p
        className="rounded-xl border bg-muted/40 px-5 py-3 text-sm"
        role="note"
      >
        {t("usage.coverage")}
      </p>

      <MetricSection
        description={t("comparedWith", { count: days })}
        title={t("headline")}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            change={change.relative(totals.costUsd)}
            label={t("usage.platformCost")}
            lowerIsBetter
            note={t("usage.platformCostNote")}
            testId="usage-cost"
            value={money.usd(spent)}
          />
          <MetricCard
            change={change.relative(totals.calls)}
            label={t("usage.platformCalls")}
            note={t("usage.byokNote", { count: totals.byokCalls.current })}
            testId="usage-calls"
            value={format.count(totals.calls.current)}
          />
          <MetricCard
            change={change.points(totals.failedShare)}
            label={t("usage.failedShare")}
            lowerIsBetter
            note={t("usage.failedShareNote")}
            value={format.ratio(totals.failedShare.current)}
          />
          <MetricCard
            change={change.relative(totals.missingCostCalls)}
            label={t("usage.missingCost")}
            lowerIsBetter
            note={t("usage.missingCostNote")}
            testId="usage-missing"
            value={format.count(totals.missingCostCalls.current)}
          />
          <MetricCard
            change={change.relative(totals.inputTokens)}
            label={t("usage.inputTokens")}
            value={money.tokens(totals.inputTokens.current)}
          />
          <MetricCard
            change={change.relative(totals.outputTokens)}
            label={t("usage.outputTokens")}
            value={money.tokens(totals.outputTokens.current)}
          />
        </div>
      </MetricSection>

      <MetricSection description={t("byDay")} title={t("usage.trend")}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title={t("usage.costTrend")}>
            <TrendChart
              dates={charts.dates}
              formatValue={money.usd}
              series={charts.cost}
              title={t("usage.costTrend")}
            />
          </Panel>
          <Panel title={t("usage.callTrend")}>
            <TrendChart
              dates={charts.dates}
              series={charts.calls}
              title={t("usage.callTrend")}
            />
          </Panel>
        </div>
        <details className="rounded-xl border px-5 py-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t("dailyTable")}
          </summary>
          <div className="mt-3 max-h-96 overflow-y-auto">
            <MetricTable
              headers={[
                t("date"),
                t("usage.cost"),
                t("usage.calls"),
                t("usage.failedCalls"),
              ]}
              label={t("dailyTable")}
              rows={[...data.daily].reverse().map((day) => ({
                key: day.date,
                cells: [
                  day.date,
                  money.usd(day.costUsd),
                  format.count(day.calls),
                  format.count(day.failedCalls),
                ],
              }))}
            />
          </div>
        </details>
      </MetricSection>

      <MetricSection
        description={t("usage.breakdownNote")}
        title={t("usage.breakdown")}
      >
        <Panel testId="usage-providers" title={t("usage.byProvider")}>
          {groupTable(
            t("usage.byProvider"),
            t("usage.provider"),
            data.providers.map((row) => ({
              ...row,
              key: String(row.provider),
              name: unknown(row.provider),
            })),
          )}
        </Panel>
        <Panel
          description={
            otherModels.models > 0
              ? t("usage.otherModels", {
                  count: otherModels.models,
                  calls: otherModels.calls,
                  cost: money.usd(otherModels.costUsd),
                })
              : undefined
          }
          testId="usage-models"
          title={t("usage.byModel")}
        >
          {groupTable(
            t("usage.byModel"),
            t("usage.model"),
            data.models.map((row) => ({
              ...row,
              key: `${row.provider} ${row.model}`,
              name: (
                // Model ids are long: on a phone they wrap so the cost beside
                // them stays on screen.
                <span className="block w-36 break-all whitespace-normal sm:w-auto sm:whitespace-nowrap">
                  {`${unknown(row.model)} · ${unknown(row.provider)}`}
                </span>
              ),
            })),
          )}
        </Panel>
        <Panel testId="usage-operations" title={t("usage.byOperation")}>
          {groupTable(
            t("usage.byOperation"),
            t("usage.operation"),
            data.operations.map((row) => ({
              ...row,
              key: row.operation,
              name: row.operation,
            })),
          )}
        </Panel>
      </MetricSection>

      <MetricSection title={t("usage.sourceAndSpenders")}>
        <div className="grid items-start gap-3 lg:grid-cols-2">
          <Panel
            description={t("usage.basisNote", {
              pending: costBasis.pendingCalls,
              failed: costBasis.reconcileFailedCalls,
            })}
            testId="usage-basis"
            title={t("usage.basis")}
          >
            <BarList
              bars={basis.map(([key, value]) => ({
                label: t(`usage.basisKind.${key}.label`),
                hint: t(`usage.basisKind.${key}.rule`),
                value,
                text: `${money.usd(value)} · ${share(value)}`,
              }))}
            />
          </Panel>
          <Panel
            description={t("usage.spendersNote")}
            testId="usage-users"
            title={t("usage.spenders")}
          >
            {data.users.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("usage.noSpend")}
              </p>
            ) : (
              <MetricTable
                headers={[t("usage.user"), t("usage.cost"), t("usage.calls")]}
                label={t("usage.spenders")}
                rows={data.users.map((user) => ({
                  key: String(user.userId),
                  cells: [
                    user.userId === null ? (
                      t("usage.noUser")
                    ) : user.email === null ? (
                      t("usage.deletedUser", { id: user.userId })
                    ) : (
                      <Link
                        className="hover:underline"
                        href={`/dashboard/admin/users/${encodeURIComponent(user.userId)}`}
                      >
                        {user.email}
                      </Link>
                    ),
                    money.usd(user.costUsd),
                    format.count(user.calls),
                  ],
                }))}
              />
            )}
          </Panel>
        </div>
      </MetricSection>

      <Metering billing={billing} />

      <MetricDefinitions keys={DEFINITIONS} namespace="usage.definition" />
    </div>
  );
}

/** What users were metered, which is their balance and not the platform's cost. */
function Metering({
  billing,
}: {
  billing: AdminMetricsUsageResponse["billing"];
}) {
  const t = useTranslations("dashboardAdmin.metrics");
  const format = useMetricFormats();
  const change = useMetricChanges();

  if (!billing) {
    return (
      <MetricSection title={t("usage.metering")}>
        <p className="text-sm text-muted-foreground">{t("usage.notMetered")}</p>
      </MetricSection>
    );
  }
  return (
    <MetricSection
      description={t(`usage.meteringMode.${billing.mode}`)}
      title={t("usage.metering")}
    >
      <div className="grid items-start gap-3 lg:grid-cols-2">
        {(["credits", "pages"] as const).map((unit) => {
          const { total, byFeature } = billing[unit];
          const title = t(`usage.${unit}`);
          return (
            <div className="flex min-w-0 flex-col gap-3" key={unit}>
              <MetricCard
                change={change.relative(total)}
                label={title}
                note={t("usage.netNote")}
                testId={`usage-${unit}`}
                value={format.count(total.current)}
              />
              {byFeature.length > 0 ? (
                <Panel title={t("usage.byFeature")}>
                  <MetricTable
                    headers={[
                      t("usage.feature"),
                      t("usage.thisPeriod"),
                      t("usage.periodBefore"),
                    ]}
                    label={title}
                    rows={byFeature.map((row) => ({
                      key: row.feature,
                      cells: [
                        row.feature,
                        format.count(row.current),
                        format.count(row.previous),
                      ],
                    }))}
                  />
                </Panel>
              ) : null}
            </div>
          );
        })}
      </div>
    </MetricSection>
  );
}

const DEFINITIONS = [
  "range",
  "call",
  "platform",
  "cost",
  "failed",
  "latency",
  "users",
  "metered",
  "gaps",
] as const;
