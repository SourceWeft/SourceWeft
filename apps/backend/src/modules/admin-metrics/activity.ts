/**
 * Active-user counts from the days people sent messages. Days are counted back
 * from the end of the period: 1 is yesterday in the viewer's time zone.
 */

export type ActiveDay = {
  userId: string;
  daysAgo: number;
  /** The user had signed up within the 7 days up to this day. */
  isNew: boolean;
};

export type DayCounts = {
  dau: number;
  newUserDau: number;
  wau: number;
  mau: number;
  longTerm: number;
};

const WEEK = 7;
/** The days a monthly count reaches back over. */
export const MONTH_DAYS = 30;
const LONG_TERM_WEEKS = 4;
const LONG_TERM_ACTIVE_WEEKS = 3;

/**
 * How far back the days must reach: the previous period for its daily average,
 * and 30 days behind the oldest day a monthly count is asked for.
 */
export function activityWindowDays(days: number): number {
  return Math.max(days * 2, days + MONTH_DAYS);
}

export function countActiveUsers(
  rows: readonly ActiveDay[],
  daysAgo: readonly number[],
): Map<number, DayCounts> {
  const counts = new Map<number, DayCounts>(
    daysAgo.map((day) => [
      day,
      { dau: 0, newUserDau: 0, wau: 0, mau: 0, longTerm: 0 },
    ]),
  );
  for (const days of groupByUser(rows).values()) {
    const oldest = Math.max(...days.keys());
    // seen[n] = how many of the days 1…n the user was active on.
    const seen = [0];
    for (let day = 1; day <= oldest; day++) {
      seen[day] = seen[day - 1]! + (days.has(day) ? 1 : 0);
    }
    const activeWithin = (from: number, length: number) =>
      from <= oldest &&
      seen[Math.min(from + length - 1, oldest)]! > seen[from - 1]!;

    for (const [day, total] of counts) {
      const isNew = days.get(day);
      if (isNew !== undefined) {
        total.dau++;
        if (isNew) total.newUserDau++;
      }
      if (activeWithin(day, WEEK)) total.wau++;
      if (activeWithin(day, MONTH_DAYS)) total.mau++;
      let weeks = 0;
      for (let week = 0; week < LONG_TERM_WEEKS; week++) {
        if (activeWithin(day + week * WEEK, WEEK)) weeks++;
      }
      if (weeks >= LONG_TERM_ACTIVE_WEEKS) total.longTerm++;
    }
  }
  return counts;
}

/** People active at least once on the days `from`…`to`, both included. */
export function countUsersBetween(
  rows: readonly ActiveDay[],
  from: number,
  to: number,
): number {
  const users = new Set<string>();
  for (const row of rows) {
    if (row.daysAgo >= from && row.daysAgo <= to) users.add(row.userId);
  }
  return users.size;
}

/** user → day → whether the user was new on that day. */
function groupByUser(rows: readonly ActiveDay[]) {
  const users = new Map<string, Map<number, boolean>>();
  for (const row of rows) {
    let days = users.get(row.userId);
    if (!days) users.set(row.userId, (days = new Map()));
    days.set(row.daysAgo, row.isNew);
  }
  return users;
}
