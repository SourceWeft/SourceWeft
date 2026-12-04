"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@sourceweft/ui-web/lib/utils";

/** How admin numbers are written, in the viewer's language. */
export function useMetricFormats() {
  const locale = useLocale();
  const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  return {
    count: (value: number) => integer.format(value),
    average: (value: number | null) =>
      value === null ? "—" : decimal.format(value),
    ratio: (value: number | null) =>
      value === null ? "—" : percent.format(value),
    decimal,
    percent,
  };
}

export type MetricChange = {
  direction: "up" | "down" | "same";
  text: string;
} | null;

/** Counts and averages change by a share of the previous value. */
export function useMetricChanges() {
  const t = useTranslations("dashboardAdmin.metrics");
  const { decimal, percent } = useMetricFormats();
  const direction = (difference: number) =>
    difference > 0 ? "up" : difference < 0 ? "down" : "same";
  return {
    /** Nothing to compare with when the previous value is zero or unknown. */
    relative(value: {
      current: number | null;
      previous: number | null;
    }): MetricChange {
      if (value.current === null || !value.previous) return null;
      const difference = (value.current - value.previous) / value.previous;
      return {
        direction: direction(difference),
        text: percent.format(Math.abs(difference)),
      };
    },
    /** Ratios change by percentage points. */
    points(value: {
      current: number | null;
      previous: number | null;
    }): MetricChange {
      if (value.current === null || value.previous === null) return null;
      const difference = (value.current - value.previous) * 100;
      return {
        direction: direction(Math.round(difference * 10)),
        text: t("points", { value: decimal.format(Math.abs(difference)) }),
      };
    },
  };
}

export function MetricCard({
  label,
  value,
  change = null,
  lowerIsBetter = false,
  note,
  testId,
}: {
  label: string;
  value: string;
  change?: MetricChange;
  lowerIsBetter?: boolean;
  note?: string;
  testId?: string;
}) {
  const t = useTranslations("dashboardAdmin.metrics");
  const good =
    change && change.direction !== "same"
      ? (change.direction === "up") !== lowerIsBetter
      : null;
  return (
    <div
      className="flex h-full min-w-0 flex-col gap-1.5 rounded-xl border p-4"
      data-testid={testId}
    >
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="flex flex-wrap items-baseline gap-x-2.5">
        <span className="text-3xl font-semibold tabular-nums tracking-tight">
          {value}
        </span>
        {change ? (
          <span
            className={cn(
              "inline-flex items-center gap-0.5 text-xs font-medium tabular-nums",
              good === null && "text-muted-foreground",
              good === true && "text-emerald-700 dark:text-emerald-400",
              good === false && "text-red-700 dark:text-red-400",
            )}
          >
            {change.direction === "up" ? (
              <ArrowUp aria-label={t("up")} className="size-3" />
            ) : change.direction === "down" ? (
              <ArrowDown aria-label={t("down")} className="size-3" />
            ) : null}
            {change.text}
          </span>
        ) : null}
      </p>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}
