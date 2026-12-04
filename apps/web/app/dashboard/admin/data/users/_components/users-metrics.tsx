"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  ADMIN_METRICS_DEFAULT_DAYS,
  ADMIN_METRICS_RANGES,
  ADMIN_RETENTION_WEEKS,
  type AdminMetricsDays,
  type AdminMetricsUsersResponse,
} from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import {
  getAdminUserMetrics,
  parseMetricsDays,
} from "../../../../../../lib/admin-metrics";
import {
  AdminError,
  AdminHeader,
  AdminLoading,
} from "../../../_components/admin-ui";
import {
  MetricCard,
  useMetricChanges,
  useMetricFormats,
} from "../../../_components/metric-card";
import { BarList, MetricSection, MetricTable, Panel } from "./panels";
import { TrendChart } from "./trend-chart";

type Loaded = {
  days: AdminMetricsDays;
  data: AdminMetricsUsersResponse | null;
  failed: boolean;
};

/**
 * Users and conversations (Issue #828): counts only, administrators left out.
 * The range lives in the address.
 */
export function UsersMetrics() {
  const t = useTranslations("dashboardAdmin.metrics");
  const router = useRouter();
  const pathname = usePathname();
  const days = parseMetricsDays(useSearchParams().get("days"));
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);

  React.useEffect(() => {
    // An older answer that arrives after a newer request is dropped.
    let cancelled = false;
    setLoaded(null);
    void getAdminUserMetrics(days)
      .then((data) => {
        if (!cancelled) setLoaded({ days, data, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ days, data: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [days, attempt]);

  const current = loaded?.days === days ? loaded : null;
  const reload = () => setAttempt((value) => value + 1);

  return (
    <>
      <AdminHeader
        actions={
          <>
            <div aria-label={t("range")} className="flex gap-1" role="group">
              {ADMIN_METRICS_RANGES.map((option) => (
                <Button
                  aria-pressed={option === days}
                  key={option}
                  onClick={() =>
                    router.replace(
                      option === ADMIN_METRICS_DEFAULT_DAYS
                        ? pathname
                        : `${pathname}?days=${option}`,
                      { scroll: false },
                    )
                  }
                  size="sm"
                  variant={option === days ? "default" : "outline"}
                >
                  {t("days", { count: option })}
                </Button>
              ))}
            </div>
            <Button
              aria-label={t("refresh")}
              onClick={reload}
              size="icon"
              variant="outline"
            >
              <RefreshCw className="size-4" />
            </Button>
          </>
        }
        description={
          current?.data
            ? t("period", {
                from: current.data.range.from,
                to: current.data.range.to,
                timeZone: current.data.range.timeZone,
              })
            : t("description")
        }
        title={t("title")}
      />
      {current?.failed ? (
        <AdminError
          action={
            <Button onClick={reload} size="sm" variant="outline">
              {t("retry")}
            </Button>
          }
          className="mt-6"
        >
          {t("loadFailed")}
        </AdminError>
      ) : current?.data ? (
        <Dashboard data={current.data} />
      ) : (
        <AdminLoading className="mt-4">{t("loading")}</AdminLoading>
      )}
    </>
  );
}

function Dashboard({ data }: { data: AdminMetricsUsersResponse }) {
  const t = useTranslations("dashboardAdmin.metrics");
  const format = useMetricFormats();
  const change = useMetricChanges();
  const { core, conversations, other, segments, activation } = data;
  const { days } = data.range;

  const charts = React.useMemo(() => {
    const values = (key: keyof AdminMetricsUsersResponse["daily"][number]) =>
      data.daily.map((day) => Number(day[key]));
    return {
      dates: data.daily.map((day) => day.date),
      active: [
        { label: t("dau"), values: values("dau") },
        { label: t("wau"), values: values("wau") },
        { label: t("mau"), values: values("mau") },
      ],
      composition: [
        {
          label: t("returningActive"),
          values: data.daily.map((day) => day.dau - day.newUserDau),
        },
        { label: t("newActive"), values: values("newUserDau") },
      ],
      longTerm: [{ label: t("longTerm"), values: values("longTerm") }],
      conversations: [
        { label: t("newConversations"), values: values("newConversations") },
        { label: t("multiTurn"), values: values("multiTurnConversations") },
      ],
    };
  }, [data, t]);

  /** `count · share of the whole`. */
  const part = (value: number, whole: number) =>
    whole === 0
      ? format.count(value)
      : `${format.count(value)} · ${format.percent.format(value / whole)}`;
  const comparedNote = t("comparedWith", { count: days });

  return (
    <div className="mt-8 flex flex-col gap-10">
      <MetricSection
        description={t("headlineNote", { count: days })}
        title={t("headline")}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            change={change.relative(core.dau)}
            label={t("dauYesterday")}
            note={t("dauNote")}
            testId="metric-dau"
            value={format.count(core.dau.current)}
          />
          <MetricCard
            change={change.relative(core.wau)}
            label={t("wau")}
            note={t("wauNote")}
            value={format.count(core.wau.current)}
          />
          <MetricCard
            change={change.relative(core.mau)}
            label={t("mau")}
            note={t("mauNote")}
            value={format.count(core.mau.current)}
          />
          <MetricCard
            change={change.points(core.stickiness)}
            label={t("stickiness")}
            note={t("stickinessNote")}
            value={format.ratio(core.stickiness.current)}
          />
          <MetricCard
            change={change.relative(core.longTerm)}
            label={t("longTerm")}
            note={t("longTermNote")}
            value={format.count(core.longTerm.current)}
          />
          <MetricCard
            change={change.relative(core.signups)}
            label={t("signups")}
            note={t("signupsNote", {
              rate: format.ratio(
                core.signups.current === 0
                  ? null
                  : core.verifiedSignups / core.signups.current,
              ),
            })}
            value={format.count(core.signups.current)}
          />
          <MetricCard
            change={change.relative(core.newConversations)}
            label={t("newConversations")}
            note={t("newConversationsNote")}
            value={format.count(core.newConversations.current)}
          />
          <MetricCard
            change={change.points(core.multiTurnShare)}
            label={t("multiTurnShare")}
            note={t("multiTurnShareNote", {
              count: core.multiTurnConversations.current,
            })}
            testId="metric-multi-turn-share"
            value={format.ratio(core.multiTurnShare.current)}
          />
        </div>
      </MetricSection>

      <MetricSection description={t("byDay")} title={t("activity")}>
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title={t("activeTrend")}>
            <TrendChart
              dates={charts.dates}
              series={charts.active}
              title={t("activeTrend")}
            />
          </Panel>
          <Panel description={t("compositionNote")} title={t("composition")}>
            <TrendChart
              dates={charts.dates}
              series={charts.composition}
              title={t("composition")}
            />
          </Panel>
        </div>
        <details className="rounded-xl border px-5 py-3">
          <summary className="cursor-pointer text-sm">
            {t("dailyTable")}
          </summary>
          <div className="mt-3 max-h-80 overflow-y-auto">
            <MetricTable
              headers={[
                t("date"),
                t("dau"),
                t("newActive"),
                t("wau"),
                t("mau"),
                t("longTerm"),
                t("newConversations"),
                t("multiTurn"),
              ]}
              label={t("dailyTable")}
              rows={[...data.daily].reverse().map((day) => ({
                key: day.date,
                cells: [
                  day.date,
                  format.count(day.dau),
                  format.count(day.newUserDau),
                  format.count(day.wau),
                  format.count(day.mau),
                  format.count(day.longTerm),
                  format.count(day.newConversations),
                  format.count(day.multiTurnConversations),
                ],
              }))}
            />
          </div>
        </details>
      </MetricSection>

      <MetricSection
        description={t("retentionSectionNote")}
        title={t("retentionSection")}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel
            description={t("segmentsNote", { count: segments.total })}
            testId="metric-segments"
            title={t("segments")}
          >
            <BarList
              bars={(
                [
                  "longTerm",
                  "new",
                  "returning",
                  "occasional",
                  "dormant",
                  "never",
                ] as const
              ).map((key) => ({
                label: t(`segment.${key}.label`),
                hint: t(`segment.${key}.rule`),
                value: segments[key],
                text: part(segments[key], segments.total),
                muted: key === "dormant" || key === "never",
              }))}
            />
          </Panel>
          <div className="flex min-w-0 flex-col gap-3">
            <Panel
              description={t("longTermTrendNote")}
              title={t("longTermTrend")}
            >
              <TrendChart
                dates={charts.dates}
                series={charts.longTerm}
                title={t("longTermTrend")}
              />
            </Panel>
            <Panel
              description={t("activationNote")}
              testId="metric-activation"
              title={t("activation")}
            >
              <BarList
                bars={(
                  [
                    "signups",
                    "verified",
                    "firstMessage",
                    "multiTurn",
                    "returned",
                  ] as const
                ).map((key) => ({
                  label: t(`activationStep.${key}`),
                  value: activation[key],
                  text: part(activation[key], activation.signups),
                }))}
              />
            </Panel>
          </div>
        </div>
        <Panel
          description={t("cohortsNote")}
          testId="metric-retention"
          title={t("cohorts")}
        >
          <MetricTable
            headers={[
              t("signupWeek"),
              t("people"),
              ...Array.from({ length: ADMIN_RETENTION_WEEKS }, (_, index) =>
                t("week", { number: index + 1 }),
              ),
            ]}
            label={t("cohorts")}
            rows={data.retention.map((cohort) => ({
              key: cohort.weekStart,
              cells: [
                cohort.weekStart,
                format.count(cohort.size),
                ...cohort.retained.map((people, index) =>
                  people === null || cohort.size === 0 ? (
                    <span className="text-muted-foreground" key={index}>
                      —
                    </span>
                  ) : (
                    <RetentionCell
                      key={index}
                      share={people / cohort.size}
                      text={format.ratio(people / cohort.size)}
                    />
                  ),
                ),
              ],
            }))}
          />
        </Panel>
      </MetricSection>

      <MetricSection
        description={t("conversationsNote")}
        title={t("conversations")}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <MetricCard
            change={change.relative(conversations.active)}
            label={t("activeConversations")}
            note={t("activeConversationsNote")}
            value={format.count(conversations.active.current)}
          />
          <MetricCard
            change={change.relative(conversations.turns)}
            label={t("turns")}
            note={t("turnsNote")}
            value={format.count(conversations.turns.current)}
          />
          <MetricCard
            change={change.relative(conversations.singleTurn)}
            label={t("singleTurn")}
            note={t("singleTurnNote")}
            value={format.count(conversations.singleTurn.current)}
          />
          <MetricCard
            change={change.relative(conversations.multiTurn)}
            label={t("multiTurnConversations")}
            note={t("deepNote", { count: conversations.deep.current })}
            value={format.count(conversations.multiTurn.current)}
          />
          <MetricCard
            change={change.relative(conversations.averageTurns)}
            label={t("averageTurns")}
            note={t("medianNote", {
              value: format.average(conversations.medianTurns),
            })}
            value={format.average(conversations.averageTurns.current)}
          />
          <MetricCard
            change={change.relative(conversations.perActiveUser)}
            label={t("perActiveUser")}
            note={t("perActiveUserNote")}
            value={format.average(conversations.perActiveUser.current)}
          />
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title={t("conversationTrend")}>
            <TrendChart
              dates={charts.dates}
              series={charts.conversations}
              title={t("conversationTrend")}
            />
          </Panel>
          <Panel
            description={t("distributionNote", {
              count: core.newConversations.current,
            })}
            testId="metric-distribution"
            title={t("distribution")}
          >
            <BarList
              bars={(
                [
                  "one",
                  "two",
                  "threeToFour",
                  "fiveToNine",
                  "tenOrMore",
                ] as const
              ).map((key) => ({
                label: t(`turnBucket.${key}`),
                value: data.turnDistribution[key],
                text: part(
                  data.turnDistribution[key],
                  core.newConversations.current,
                ),
              }))}
            />
          </Panel>
        </div>
      </MetricSection>

      <MetricSection description={comparedNote} title={t("otherUsage")}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            change={change.relative(other.sources)}
            label={t("sources")}
            note={t("stillPresent")}
            value={format.count(other.sources.current)}
          />
          <MetricCard
            change={change.relative(other.artifacts)}
            label={t("artifacts")}
            note={t("stillPresent")}
            value={format.count(other.artifacts.current)}
          />
          <MetricCard
            change={change.points(other.runFailureRate)}
            label={t("runFailureRate")}
            lowerIsBetter
            note={t("runFailureRateNote")}
            value={format.ratio(other.runFailureRate.current)}
          />
          <MetricCard
            change={change.relative(other.automatedConversations)}
            label={t("automatedConversations")}
            note={t("automatedConversationsNote")}
            value={format.count(other.automatedConversations.current)}
          />
        </div>
      </MetricSection>

      <Definitions />
    </div>
  );
}

/** Darker the more of the week stayed; the share is always written too. */
function RetentionCell({ share, text }: { share: number; text: string }) {
  return (
    <span
      className="inline-block min-w-12 rounded px-2 py-0.5"
      style={{
        backgroundColor: `rgba(37,125,224,${0.08 + Math.min(share, 0.5) * 0.5})`,
      }}
    >
      {text}
    </span>
  );
}

const DEFINITIONS = [
  "range",
  "active",
  "stickiness",
  "longTerm",
  "conversation",
  "turn",
  "multiTurn",
  "returning",
  "retention",
  "activation",
  "excluded",
  "history",
] as const;

function Definitions() {
  const t = useTranslations("dashboardAdmin.metrics");
  return (
    <details className="rounded-xl border px-5 py-3">
      <summary className="cursor-pointer text-sm font-medium">
        {t("definitions")}
      </summary>
      <dl className="mt-3 flex flex-col divide-y text-sm">
        {DEFINITIONS.map((key) => (
          <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr]" key={key}>
            <dt className="font-medium">{t(`definition.${key}.term`)}</dt>
            <dd className="text-muted-foreground">
              {t(`definition.${key}.text`)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
