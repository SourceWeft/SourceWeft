import type { AdminMetricsDays } from "@sourceweft/contracts";

/** Calendar and ratio helpers shared by the admin metrics. */

/** `YYYY-MM-DD` moved by whole days; calendar arithmetic, no time zone. */
export function shiftDay(date: string, days: number): string {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

export function share(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

export function pair<T>(current: T, previous: T) {
  return { current, previous };
}

/** 1…`days`: the period's days, counted back from its end. */
export function periodDays(days: number): number[] {
  return Array.from({ length: days }, (_, index) => index + 1);
}

/** The `days` full days ending the day before `today`. */
export function periodRange(
  today: string,
  days: AdminMetricsDays,
  timeZone: string,
) {
  return {
    days,
    timeZone,
    from: shiftDay(today, -days),
    to: shiftDay(today, -1),
  };
}
