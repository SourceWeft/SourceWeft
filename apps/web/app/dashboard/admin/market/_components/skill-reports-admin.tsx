"use client";

import * as React from "react";
import Link from "next/link";
import { Flag, Loader2, MessageSquare } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Textarea } from "@sourceweft/ui-web/components/ui/textarea";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { useAdminOverview } from "../../_components/admin-overview-context";
import { AdminPagination } from "../../_components/admin-pagination";
import {
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminLoading,
} from "../../_components/admin-ui";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { useAdminPage } from "../../_components/use-admin-page";
import {
  changeSkillReportsView,
  parseSkillReportsView,
  skillReportsViewSearch,
} from "../../../../../lib/admin-queue-query";
import {
  listSkillReports,
  resolveSkillReport,
  type SkillReportAction,
  type SkillReportItem,
  type SkillReportStatus,
} from "../../../../../lib/skill-reports";

const STATUSES: SkillReportStatus[] = ["open", "actioned", "dismissed"];

const reportsViewCodec = {
  parse: parseSkillReportsView,
  toSearch: skillReportsViewSearch,
  change: changeSkillReportsView,
};

/** Actions that change the market and are asked about twice. */
const DESTRUCTIVE: ReadonlySet<SkillReportAction> = new Set([
  "withdraw_skill",
  "revoke_version",
  "hide_review",
]);

/** The actions offered on a report; hiding a review only for a review report. */
export function reportActions(report: SkillReportItem): SkillReportAction[] {
  return [
    "dismiss",
    "none",
    "withdraw_skill",
    "revoke_version",
    ...(report.review ? (["hide_review"] as const) : []),
  ];
}

/** In the viewer's own time zone, worded for the active locale. */
function formatDate(iso: string | null, locale: string) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(locale);
}

function ReportCard({
  report,
  onResolved,
}: {
  report: SkillReportItem;
  onResolved: (count: number) => void;
}) {
  const t = useTranslations("dashboardSkillReports");
  const locale = useLocale();
  const [resolution, setResolution] = React.useState("");
  const [alsoSameTarget, setAlsoSameTarget] = React.useState(false);
  const [confirming, setConfirming] = React.useState<SkillReportAction | null>(
    null,
  );
  // The action running, or done while the card is still shown.
  const [decision, setDecision] = React.useState<{
    action: SkillReportAction;
    done: boolean;
  } | null>(null);
  const [seenReport, setSeenReport] = React.useState(report);
  if (seenReport !== report) {
    // Loaded again: a report still listed can be decided again.
    setSeenReport(report);
    if (decision?.done) setDecision(null);
  }
  const [error, setError] = React.useState<string | null>(null);
  const open = report.status === "open";

  async function resolve(action: SkillReportAction) {
    if (DESTRUCTIVE.has(action) && confirming !== action) {
      setConfirming(action);
      return;
    }
    setConfirming(null);
    setDecision({ action, done: false });
    setError(null);
    try {
      const result = await resolveSkillReport(report.id, {
        action,
        resolution,
        alsoResolveSameTarget: alsoSameTarget,
      });
      // Stays busy: the reload takes the card away.
      setDecision({ action, done: true });
      onResolved(result.resolvedReportIds.length);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message
          ? `${t("admin.resolveError")} ${failure.message}`
          : t("admin.resolveError"),
      );
      setDecision(null);
    }
  }

  const reporter = report.reporter;
  return (
    <li
      className="space-y-3 rounded-lg border p-4"
      data-testid="skill-report-item"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/dashboard/skills/${encodeURIComponent(report.skill.slug)}`}
          className="font-medium hover:underline"
        >
          {report.skill.displayName}
        </Link>
        <span className="text-xs text-muted-foreground">
          {report.skill.slug}
        </span>
        <Badge variant="outline">
          {t.has(`admin.visibility.${report.skill.visibility}`)
            ? t(`admin.visibility.${report.skill.visibility}`)
            : report.skill.visibility}
        </Badge>
        {report.skill.listingHold ? (
          <Badge variant="outline">{t("admin.held")}</Badge>
        ) : null}
        <Badge variant="secondary">
          <Flag className="size-3" aria-hidden />
          {t.has(`reasons.${report.reason}`)
            ? t(`reasons.${report.reason}`)
            : report.reason}
        </Badge>
        <span className="ml-auto text-xs text-muted-foreground">
          {formatDate(report.createdAt, locale)}
        </span>
      </div>

      <p className="whitespace-pre-wrap text-sm">
        {report.details || (
          <span className="text-muted-foreground">{t("admin.noDetails")}</span>
        )}
      </p>

      {report.review ? (
        <div
          className="rounded-md bg-muted/50 p-3 text-sm"
          data-testid="skill-report-review"
        >
          <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <MessageSquare className="size-3" aria-hidden />
            {t("admin.aboutReview")} · {"★".repeat(report.review.rating)}
            {report.review.status === "hidden"
              ? ` · ${t("admin.reviewHidden")}`
              : null}
          </p>
          <p className="whitespace-pre-wrap">{report.review.excerpt}</p>
        </div>
      ) : null}

      <dl className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-[auto_1fr] sm:gap-x-3">
        <dt>{t("admin.reportedBy")}</dt>
        <dd className="text-foreground">
          {reporter.userId ? reporter.displayName : t("admin.anonymous")}
        </dd>
        {reporter.contactEmail ? (
          <>
            <dt>{t("admin.contact")}</dt>
            <dd>
              <a
                className="text-foreground hover:underline"
                href={`mailto:${reporter.contactEmail}`}
              >
                {reporter.contactEmail}
              </a>
            </dd>
          </>
        ) : null}
        {reporter.accountEmail ? (
          <>
            <dt>{t("admin.account")}</dt>
            <dd className="text-foreground">{reporter.accountEmail}</dd>
          </>
        ) : null}
        {!open && report.resolution ? (
          <>
            <dt>{t("admin.resolution")}</dt>
            <dd className="text-foreground">{report.resolution}</dd>
          </>
        ) : null}
        {!open && report.resolvedBy ? (
          <>
            <dt>{t("admin.resolvedBy")}</dt>
            <dd>
              {report.resolvedBy} · {formatDate(report.resolvedAt, locale)}
            </dd>
          </>
        ) : null}
      </dl>

      {report.otherOpenReports > 0 ? (
        <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
          {t("admin.otherOpen", { count: report.otherOpenReports })}
        </p>
      ) : null}

      {open ? (
        <div className="space-y-2 border-t pt-3">
          <Textarea
            aria-label={t("admin.resolutionLabel")}
            placeholder={t("admin.resolutionPlaceholder")}
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
            rows={2}
            maxLength={1000}
          />
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={alsoSameTarget}
              onChange={(event) => setAlsoSameTarget(event.target.checked)}
            />
            {t("admin.alsoResolve")}
          </label>
          {confirming ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 p-2 text-sm"
              role="alertdialog"
            >
              <span className="flex-1">
                {t.has(`admin.confirm.${confirming}`)
                  ? t(`admin.confirm.${confirming}`)
                  : null}
              </span>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => resolve(confirming)}
              >
                {t("admin.confirmAction")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirming(null)}
              >
                {t("admin.cancel")}
              </Button>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {reportActions(report).map((action) => (
              <Button
                key={action}
                type="button"
                size="sm"
                variant={DESTRUCTIVE.has(action) ? "outline" : "secondary"}
                disabled={decision !== null}
                onClick={() => resolve(action)}
              >
                {decision?.action === action ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : null}
                {t(`admin.actions.${action}`)}
              </Button>
            ))}
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * Reports about community skills and their reviews (§17.2), a page at a time.
 * The status, page and its size live in the address.
 */
export function SkillReportsAdmin() {
  const t = useTranslations("dashboardSkillReports");
  const { refresh: refreshOverview } = useAdminOverview();
  // `view` is what the address shows and what is loaded; `requested` is what the
  // filter and footer show and change.
  const { view, requested, pending, go, apply } =
    useAdminListView(reportsViewCodec);
  const fetch = React.useCallback(
    // The answer says whose it is: the last one stays while the next loads.
    async () => ({
      ...(await listSkillReports(view)),
      status: view.status,
    }),
    [view],
  );
  const { data, busy, error, reload } = useAdminPage({
    page: view.page,
    fetch,
    // A change already on its way wins; its own load follows.
    onPastEnd: (lastPage) => {
      if (!pending.current) go({ ...view, page: lastPage });
    },
  });
  const [notice, setNotice] = React.useState<string | null>(null);
  const status = requested.status;
  // Nothing to show until there is an answer for the status asked for.
  const shown = data?.status === status ? data : null;

  return (
    <section className="space-y-4">
      <AdminHeader
        description={t("admin.description")}
        title={t("admin.title")}
      />
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label={t("admin.statusFilterLabel")}
      >
        {STATUSES.map((value) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={status === value ? "default" : "outline"}
            aria-pressed={status === value}
            onClick={() => {
              setNotice(null);
              apply({ status: value });
            }}
          >
            {t(`admin.statuses.${value}`)}
          </Button>
        ))}
      </div>

      {notice ? (
        <p className="text-sm text-muted-foreground" role="status">
          {notice}
        </p>
      ) : null}

      {error ? (
        <AdminError
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void reload()}
            >
              {t("admin.retry")}
            </Button>
          }
        >
          {t("admin.loadError")}
        </AdminError>
      ) : shown === null ? (
        <AdminLoading>{t("admin.loading")}</AdminLoading>
      ) : (
        <>
          {shown.items.length === 0 ? (
            <AdminEmpty done={status === "open"}>
              {t(`admin.empty.${status}`)}
            </AdminEmpty>
          ) : (
            <ul
              aria-busy={busy}
              className={cn("space-y-3", busy && "opacity-60")}
            >
              {shown.items.map((report) => (
                <ReportCard
                  key={report.id}
                  report={report}
                  onResolved={(count) => {
                    setNotice(t("admin.resolved", { count }));
                    refreshOverview();
                    void reload();
                  }}
                />
              ))}
            </ul>
          )}
          <AdminPagination
            busy={busy}
            onPage={(page) => apply({ page })}
            onPageSize={(pageSize) => apply({ pageSize })}
            page={requested.page}
            pageSize={requested.pageSize}
            total={shown.total}
            visibleRowCount={shown.items.length}
          />
        </>
      )}
    </section>
  );
}
