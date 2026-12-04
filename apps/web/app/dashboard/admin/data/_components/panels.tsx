import type { ReactNode } from "react";
import { cn } from "@sourceweft/ui-web/lib/utils";

export function MetricSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function Panel({
  title,
  description,
  children,
  testId,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-3 rounded-xl border p-5"
      data-testid={testId}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export type Bar = {
  label: string;
  value: number;
  /** The value as written beside the bar. */
  text: string;
  /** A one-line rule for what lands in this bar. */
  hint?: string;
  /** Set apart from the bars that mean people are still around. */
  muted?: boolean;
};

/** Horizontal bars sharing one scale; every bar is labelled with its number. */
export function BarList({ bars }: { bars: Bar[] }) {
  const largest = Math.max(1, ...bars.map((bar) => bar.value));
  return (
    <ul className="flex flex-col gap-2.5">
      {bars.map((bar) => (
        <li className="flex flex-col gap-1" key={bar.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span>{bar.label}</span>
            <span className="shrink-0 tabular-nums">{bar.text}</span>
          </div>
          <span aria-hidden className="h-2 overflow-hidden rounded-sm bg-muted">
            <span
              className={cn(
                "block h-full rounded-r-sm",
                bar.muted
                  ? "bg-muted-foreground/45"
                  : "bg-[#257de0] dark:bg-[#338ced]",
              )}
              style={{ width: `${(bar.value / largest) * 100}%` }}
            />
          </span>
          {bar.hint ? (
            <span className="text-xs text-muted-foreground">{bar.hint}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** A table that scrolls sideways rather than squeezing its columns. */
export function MetricTable({
  label,
  headers,
  rows,
}: {
  label: string;
  headers: string[];
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table
        aria-label={label}
        className="w-full border-collapse text-sm tabular-nums"
      >
        <thead>
          <tr>
            {headers.map((header, index) => (
              <th
                className={cn(
                  "whitespace-nowrap border-b px-2.5 py-2 font-medium text-muted-foreground",
                  index === 0 ? "text-left" : "text-right",
                )}
                key={header}
                scope="col"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td
                  className={cn(
                    "whitespace-nowrap border-b px-2.5 py-2",
                    index === 0 ? "text-left" : "text-right",
                  )}
                  key={headers[index]}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
