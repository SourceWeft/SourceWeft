import {
  ADMIN_RETENTION_COHORTS,
  ADMIN_RETENTION_WEEKS,
} from "@sourceweft/contracts";
import { database } from "@sourceweft/db";
import type { ActiveDay } from "./activity";

/**
 * Read-only counts behind the admin metrics (Issue #828). Activity and
 * conversation numbers come from `chat_activity`, so deleting a chat does not
 * rewrite them. Nothing here selects content.
 *
 * Every query starts with the same three parameters: `$1` the viewer's today
 * (the period ends where it starts), `$2` their time zone and `$3` the users
 * left out of every count.
 */

export type MetricsScope = {
  /** `YYYY-MM-DD` in `timeZone`; not itself part of the period. */
  today: string;
  timeZone: string;
  excludedUserIds: readonly string[];
};

function params(scope: MetricsScope, ...rest: unknown[]): unknown[] {
  return [scope.today, scope.timeZone, [...scope.excludedUserIds], ...rest];
}

/** The instant the viewer's day `days` before today begins. */
function startOfDay(days: string): string {
  return `((($1::date) - (${days}))::timestamp at time zone $2)`;
}

/** The viewer's calendar day of an instant. */
function localDay(column: string): string {
  return `((${column}) at time zone $2)::date`;
}

function included(column: string): string {
  return `${column} <> all($3::text[])`;
}

/** For columns that may hold no user, such as system-created rows. */
function includedOrNobody(column: string): string {
  return `(${column} is null or ${included(column)})`;
}

/** `count(*)` filters for the period (`$4` days) and the one before it. */
function inCurrent(column: string): string {
  return `${column} >= ${startOfDay("$4::int")} and ${column} < ${startOfDay("0")}`;
}

function inPrevious(column: string): string {
  return `${column} >= ${startOfDay("$4::int * 2")} and ${column} < ${startOfDay("$4::int")}`;
}

async function rows<Row>(text: string, values: unknown[]): Promise<Row[]> {
  const result = await database.query(text, values);
  return result.rows as Row[];
}

async function oneRow<Row>(text: string, values: unknown[]): Promise<Row> {
  return (await rows<Row>(text, values))[0]!;
}

export async function readToday(now: Date, timeZone: string): Promise<string> {
  const row = await oneRow<{ today: string }>(
    `select to_char($1::timestamptz at time zone $2, 'YYYY-MM-DD') as today`,
    [now.toISOString(), timeZone],
  );
  return row.today;
}

export function readActiveDays(
  scope: MetricsScope,
  windowDays: number,
): Promise<ActiveDay[]> {
  return rows<ActiveDay>(
    `select a.user_id as "userId",
            $1::date - ${localDay("a.sent_at")} as "daysAgo",
            bool_or(${localDay('u."createdAt"')} >= ${localDay("a.sent_at")} - 6) as "isNew"
       from chat_activity a
       join "user" u on u.id = a.user_id
      where a.sent_at >= ${startOfDay("$4::int")} and a.sent_at < ${startOfDay("0")}
        and ${included("a.user_id")}
      group by 1, 2`,
    params(scope, windowDays),
  );
}

export function readSignups(
  scope: MetricsScope,
  days: number,
): Promise<{ current: number; previous: number; verified: number }> {
  return oneRow(
    `select count(*) filter (where ${inCurrent('u."createdAt"')})::int as current,
            count(*) filter (where ${inPrevious('u."createdAt"')})::int as previous,
            count(*) filter (where ${inCurrent('u."createdAt"')} and u."emailVerified")::int as verified
       from "user" u
      where u."createdAt" >= ${startOfDay("$4::int * 2")} and ${included("u.id")}`,
    params(scope, days),
  );
}

/**
 * Conversations a person started that have a message in either period, with
 * their first message and their turns so far.
 */
const CONVERSATIONS = `
  with touched as (
    select distinct thread_id
      from chat_activity
     where thread_origin = 'user' and ${included("user_id")}
       and sent_at >= ${startOfDay("$4::int * 2")} and sent_at < ${startOfDay("0")}
  ),
  conversation as (
    select a.thread_id, min(a.sent_at) as first_at, count(*)::int as turns
      from chat_activity a
      join touched using (thread_id)
     where a.thread_origin = 'user' and ${included("a.user_id")}
     group by a.thread_id
  )`;

export type NewConversationRow = {
  period: "current" | "previous";
  started: number;
  one: number;
  two: number;
  threeToFour: number;
  fiveToNine: number;
  tenOrMore: number;
  averageTurns: number;
  medianTurns: number;
};

/** A period with no new conversation has no row. */
export function readNewConversations(
  scope: MetricsScope,
  days: number,
): Promise<NewConversationRow[]> {
  return rows<NewConversationRow>(
    `${CONVERSATIONS}
     select case when ${inCurrent("first_at")} then 'current' else 'previous' end as period,
            count(*)::int as started,
            count(*) filter (where turns = 1)::int as one,
            count(*) filter (where turns = 2)::int as two,
            count(*) filter (where turns between 3 and 4)::int as "threeToFour",
            count(*) filter (where turns between 5 and 9)::int as "fiveToNine",
            count(*) filter (where turns >= 10)::int as "tenOrMore",
            avg(turns)::float8 as "averageTurns",
            percentile_cont(0.5) within group (order by turns)::float8 as "medianTurns"
       from conversation
      where first_at >= ${startOfDay("$4::int * 2")} and first_at < ${startOfDay("0")}
      group by 1`,
    params(scope, days),
  );
}

export function readDailyNewConversations(
  scope: MetricsScope,
  days: number,
): Promise<{ date: string; started: number; multiTurn: number }[]> {
  return rows(
    `${CONVERSATIONS}
     select to_char(${localDay("first_at")}, 'YYYY-MM-DD') as date,
            count(*)::int as started,
            count(*) filter (where turns >= 2)::int as "multiTurn"
       from conversation
      where ${inCurrent("first_at")}
      group by 1`,
    params(scope, days),
  );
}

export function readConversationTraffic(
  scope: MetricsScope,
  days: number,
): Promise<{
  activeCurrent: number;
  activePrevious: number;
  turnsCurrent: number;
  turnsPrevious: number;
}> {
  return oneRow(
    `select count(distinct thread_id) filter (where ${inCurrent("sent_at")})::int as "activeCurrent",
            count(distinct thread_id) filter (where ${inPrevious("sent_at")})::int as "activePrevious",
            count(*) filter (where ${inCurrent("sent_at")})::int as "turnsCurrent",
            count(*) filter (where ${inPrevious("sent_at")})::int as "turnsPrevious"
       from chat_activity
      where thread_origin = 'user' and ${included("user_id")}
        and sent_at >= ${startOfDay("$4::int * 2")} and sent_at < ${startOfDay("0")}`,
    params(scope, days),
  );
}

export function readSegments(scope: MetricsScope): Promise<{
  total: number;
  longTerm: number;
  new: number;
  returning: number;
  occasional: number;
  dormant: number;
  never: number;
}> {
  const activeBetween = (from: number, to: number) =>
    `coalesce(bool_or(a.sent_at >= ${startOfDay(String(from))} and a.sent_at < ${startOfDay(String(to))}), false)`;
  // The segments are exclusive: the first that matches wins.
  return oneRow(
    `with person as (
       select u.id,
              ${localDay('u."createdAt"')} > $1::date - 29 as recent,
              count(a.message_id) > 0 as ever,
              ${activeBetween(28, 0)} as month,
              ${activeBetween(7, 0)} as week,
              ${activeBetween(28, 7)} as earlier,
              (${activeBetween(7, 0)})::int + (${activeBetween(14, 7)})::int
                + (${activeBetween(21, 14)})::int + (${activeBetween(28, 21)})::int as weeks
         from "user" u
         left join chat_activity a
           on a.user_id = u.id and a.sent_at < ${startOfDay("0")}
        where u."createdAt" < ${startOfDay("0")} and ${included("u.id")}
        group by u.id
     ),
     segmented as (
       select case
                when not ever then 'never'
                when not month then 'dormant'
                when weeks >= 3 then 'longTerm'
                when recent then 'new'
                when week and not earlier then 'returning'
                else 'occasional'
              end as segment
         from person
     )
     select count(*)::int as total,
            count(*) filter (where segment = 'longTerm')::int as "longTerm",
            count(*) filter (where segment = 'new')::int as "new",
            count(*) filter (where segment = 'returning')::int as returning,
            count(*) filter (where segment = 'occasional')::int as occasional,
            count(*) filter (where segment = 'dormant')::int as dormant,
            count(*) filter (where segment = 'never')::int as never
       from segmented`,
    params(scope),
  );
}

export function readActivation(
  scope: MetricsScope,
  days: number,
): Promise<{
  signups: number;
  verified: number;
  firstMessage: number;
  multiTurn: number;
  returned: number;
}> {
  const firstWeek = `a.user_id = s.id and a.sent_at >= s.created_at
                     and a.sent_at < s.created_at + interval '7 days'`;
  return oneRow(
    `with signup as (
       select u.id, u."createdAt" as created_at, u."emailVerified" as verified
         from "user" u
        where ${inCurrent('u."createdAt"')} and ${included("u.id")}
     )
     select count(*)::int as signups,
            count(*) filter (where s.verified)::int as verified,
            count(*) filter (where exists (
              select 1 from chat_activity a where ${firstWeek}
            ))::int as "firstMessage",
            count(*) filter (where exists (
              select 1 from chat_activity a
               where ${firstWeek} and a.thread_origin = 'user'
               group by a.thread_id having count(*) >= 2
            ))::int as "multiTurn",
            count(*) filter (where (
              select count(distinct ${localDay("a.sent_at")})
                from chat_activity a where ${firstWeek}
            ) >= 2)::int as returned
       from signup s`,
    params(scope, days),
  );
}

/**
 * The latest sign-up weeks whose first following week is over for everyone in
 * them, oldest first. `retained[n]` counts the people active in the seven days
 * starting `n + 1` weeks after they signed up, and is null until every member
 * of the week has had those seven days.
 */
export function readRetention(
  scope: MetricsScope,
): Promise<{ weekStart: string; size: number; retained: (number | null)[] }[]> {
  return rows(
    `with cohort as (
       select (date_trunc('week', ($1::date - 21)::timestamp)::date - 7 * n) as week_start
         from generate_series(0, ${ADMIN_RETENTION_COHORTS - 1}) as n
     ),
     member as (
       select c.week_start, u.id, u."createdAt" as created_at
         from cohort c
         join "user" u
           on u."createdAt" >= (c.week_start::timestamp at time zone $2)
          and u."createdAt" < ((c.week_start + 7)::timestamp at time zone $2)
          and ${included("u.id")}
     ),
     active as (
       select distinct m.week_start, m.id,
              floor(extract(epoch from (a.sent_at - m.created_at)) / 604800)::int as week
         from member m
         join chat_activity a
           on a.user_id = m.id
          and a.sent_at >= m.created_at + interval '7 days'
          and a.sent_at < m.created_at + interval '${(ADMIN_RETENTION_WEEKS + 1) * 7} days'
          and a.sent_at < ${startOfDay("0")}
     )
     select to_char(c.week_start, 'YYYY-MM-DD') as "weekStart",
            (select count(*) from member m where m.week_start = c.week_start)::int as size,
            array(
              select case
                       -- The last member joins on the week's seventh day.
                       when c.week_start + 7 + 7 * (w + 1) <= $1::date then
                         (select count(*) from active x
                           where x.week_start = c.week_start and x.week = w)::int
                     end
                from generate_series(1, ${ADMIN_RETENTION_WEEKS}) as w
               order by w
            ) as retained
       from cohort c
      order by c.week_start`,
    params(scope),
  );
}

export function readOtherUsage(
  scope: MetricsScope,
  days: number,
): Promise<{
  sourcesCurrent: number;
  sourcesPrevious: number;
  artifactsCurrent: number;
  artifactsPrevious: number;
  completedCurrent: number;
  completedPrevious: number;
  failedCurrent: number;
  failedPrevious: number;
  automatedCurrent: number;
  automatedPrevious: number;
}> {
  const pair = (
    name: string,
    column: string,
    from: string,
    where: string,
  ) => `(select count(*) from ${from} where ${where} and ${inCurrent(column)})::int as "${name}Current",
        (select count(*) from ${from} where ${where} and ${inPrevious(column)})::int as "${name}Previous"`;
  return oneRow(
    `select ${pair("sources", "created_at", "sources", `parent_source_id is null and ${includedOrNobody("created_by")}`)},
            ${pair("artifacts", "created_at", "artifacts", `current_version_no > 0 and ${includedOrNobody("created_by")}`)},
            ${pair("completed", "finished_at", "chat_thread_runs", `status = 'completed' and ${included("user_id")}`)},
            ${pair("failed", "finished_at", "chat_thread_runs", `status = 'failed' and ${included("user_id")}`)},
            ${pair("automated", "created_at", "threads", `origin <> 'user' and ${includedOrNobody("created_by")}`)}`,
    params(scope, days),
  );
}
