"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  ADMIN_METRICS_DEFAULT_DAYS,
  ADMIN_METRICS_RANGES,
  type AdminMetricsDays,
} from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import { parseMetricsDays } from "../../../../../lib/admin-metrics";
import {
  AdminError,
  AdminHeader,
  AdminLoading,
} from "../../_components/admin-ui";

type Loaded<T> = { days: AdminMetricsDays; data: T | null };

type Ranged = { range: { from: string; to: string; timeZone: string } };

/**
 * What every admin data page shares: the range in the address, one read per
 * range, and its loading and failure states.
 */
export function MetricsPage<T extends Ranged>({
  title,
  description,
  period,
  load,
  children,
}: {
  title: string;
  /** Shown until the numbers arrive. */
  description: string;
  /** The line under the title once they have: the days they cover. */
  period: (range: Ranged["range"]) => string;
  /** Must keep its identity between renders. */
  load: (days: AdminMetricsDays) => Promise<T>;
  children: (data: T, days: AdminMetricsDays) => React.ReactNode;
}) {
  const t = useTranslations("dashboardAdmin.metrics");
  const router = useRouter();
  const pathname = usePathname();
  const days = parseMetricsDays(useSearchParams().get("days"));
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState<Loaded<T> | null>(null);

  React.useEffect(() => {
    // An older answer that arrives after a newer request is dropped.
    let cancelled = false;
    setLoaded(null);
    void load(days)
      .then((data) => {
        if (!cancelled) setLoaded({ days, data });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ days, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [days, attempt, load]);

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
        description={current?.data ? period(current.data.range) : description}
        title={title}
      />
      {current && !current.data ? (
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
        children(current.data, days)
      ) : (
        <AdminLoading className="mt-4">{t("loading")}</AdminLoading>
      )}
    </>
  );
}

/** What the numbers on a page mean, folded away at its foot. */
export function MetricDefinitions({
  namespace,
  keys,
}: {
  /** Message key holding `<key>.term` and `<key>.text`. */
  namespace: "definition" | "usage.definition";
  keys: readonly string[];
}) {
  const t = useTranslations("dashboardAdmin.metrics");
  return (
    <details className="rounded-xl border px-5 py-3">
      <summary className="cursor-pointer text-sm font-medium">
        {t("definitions")}
      </summary>
      <dl className="mt-3 flex flex-col divide-y text-sm">
        {keys.map((key) => (
          <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr]" key={key}>
            <dt className="font-medium">{t(`${namespace}.${key}.term`)}</dt>
            <dd className="text-muted-foreground">
              {t(`${namespace}.${key}.text`)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
