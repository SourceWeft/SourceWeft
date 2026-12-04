import { database } from "@sourceweft/db";

/**
 * Shared pieces of the admin metrics queries (Issue #828). Every query starts
 * with the same three parameters: `$1` the viewer's today (the period ends
 * where it starts), `$2` their time zone and `$3` the users left out.
 */

export type MetricsScope = {
  /** `YYYY-MM-DD` in `timeZone`; not itself part of the period. */
  today: string;
  timeZone: string;
  excludedUserIds: readonly string[];
};

export function params(scope: MetricsScope, ...rest: unknown[]): unknown[] {
  return [scope.today, scope.timeZone, [...scope.excludedUserIds], ...rest];
}

/** The instant the viewer's day `days` before today begins. */
export function startOfDay(days: string): string {
  return `((($1::date) - (${days}))::timestamp at time zone $2)`;
}

/** The viewer's calendar day of an instant. */
export function localDay(column: string): string {
  return `((${column}) at time zone $2)::date`;
}

export function included(column: string): string {
  return `${column} <> all($3::text[])`;
}

/** For columns that may hold no user, such as system-created rows. */
export function includedOrNobody(column: string): string {
  return `(${column} is null or ${included(column)})`;
}

/** `count(*)` filters for the period (`$4` days) and the one before it. */
export function inCurrent(column: string): string {
  return `${column} >= ${startOfDay("$4::int")} and ${column} < ${startOfDay("0")}`;
}

export function inPrevious(column: string): string {
  return `${column} >= ${startOfDay("$4::int * 2")} and ${column} < ${startOfDay("$4::int")}`;
}

export async function rows<Row>(
  text: string,
  values: unknown[],
): Promise<Row[]> {
  const result = await database.query(text, values);
  return result.rows as Row[];
}

export async function oneRow<Row>(
  text: string,
  values: unknown[],
): Promise<Row> {
  return (await rows<Row>(text, values))[0]!;
}
