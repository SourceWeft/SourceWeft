"use client";

import * as React from "react";
import { useTheme } from "next-themes";

/** Categorical slots 1–3, each mode's own steps, checked for colour blindness. */
const PALETTE = {
  light: {
    series: ["#257de0", "#f47230", "#00b894"],
    text: "#666666",
    grid: "rgba(0,0,0,0.08)",
  },
  dark: {
    series: ["#338ced", "#e76624", "#00a888"],
    text: "#9c9c9c",
    grid: "rgba(255,255,255,0.1)",
  },
};

export type TrendSeries = { label: string; values: number[] };

/**
 * A line per series over the same days. Colour follows the series' position,
 * so callers keep the order fixed. The numbers are also in the daily table.
 */
export function TrendChart({
  title,
  dates,
  series,
  formatValue,
}: {
  title: string;
  dates: string[];
  series: TrendSeries[];
  /** For values that are not whole counts. Must keep its identity. */
  formatValue?: (value: number) => string;
}) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const { resolvedTheme } = useTheme();
  const colors = PALETTE[resolvedTheme === "dark" ? "dark" : "light"];

  React.useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | undefined;
    // Loaded here so the chart library stays out of every other page.
    void import("chart.js").then(
      ({
        CategoryScale,
        Chart,
        LinearScale,
        LineController,
        LineElement,
        PointElement,
        Tooltip,
      }) => {
        if (cancelled || !canvas.current) return;
        Chart.register(
          CategoryScale,
          LinearScale,
          LineController,
          LineElement,
          PointElement,
          Tooltip,
        );
        const axis = {
          border: { display: false },
          ticks: { color: colors.text, maxRotation: 0 },
        };
        const chart = new Chart(canvas.current, {
          type: "line",
          data: {
            labels: dates.map((date) => date.slice(5)),
            datasets: series.map((line, index) => ({
              label: line.label,
              data: line.values,
              borderColor: colors.series[index],
              backgroundColor: colors.series[index],
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 4,
            })),
          },
          options: {
            animation: false,
            maintainAspectRatio: false,
            // One tooltip for the day under the pointer, listing every series.
            interaction: { mode: "index", intersect: false },
            plugins: formatValue
              ? {
                  tooltip: {
                    callbacks: {
                      label: (item) =>
                        `${item.dataset.label}: ${formatValue(Number(item.parsed.y))}`,
                    },
                  },
                }
              : undefined,
            scales: {
              x: { ...axis, grid: { display: false } },
              y: {
                ...axis,
                beginAtZero: true,
                grid: { color: colors.grid },
                ticks: formatValue
                  ? {
                      ...axis.ticks,
                      callback: (value) => formatValue(Number(value)),
                    }
                  : { ...axis.ticks, precision: 0 },
              },
            },
          },
        });
        destroy = () => chart.destroy();
      },
    );
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [colors, dates, formatValue, series]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {series.length > 1 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {series.map((line, index) => (
            <li className="flex items-center gap-1.5" key={line.label}>
              <span
                aria-hidden
                className="h-0.5 w-4 rounded-full"
                style={{ backgroundColor: colors.series[index] }}
              />
              {line.label}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="relative h-52">
        <canvas aria-label={title} ref={canvas} role="img" />
      </div>
    </div>
  );
}
