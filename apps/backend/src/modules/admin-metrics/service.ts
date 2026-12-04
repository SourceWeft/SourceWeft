import type {
  AdminMetricsCoreResponse,
  AdminMetricsQuery,
  AdminMetricsUsersResponse,
} from "@sourceweft/contracts";
import { config } from "../../shared/config";
import {
  activityWindowDays,
  countActiveUsers,
  countUsersBetween,
  type DayCounts,
  MONTH_DAYS,
} from "./activity";
import {
  type MetricsScope,
  type NewConversationRow,
  readActivation,
  readActiveDays,
  readConversationTraffic,
  readDailyNewConversations,
  readNewConversations,
  readOtherUsage,
  readRetention,
  readSegments,
  readSignups,
  readToday,
} from "./repository";

/**
 * The admin metrics (Issue #828). The headline numbers and the dashboard come
 * from the same calculation, so the two can never disagree. Administrators are
 * left out of every count.
 */

type Input = AdminMetricsQuery & { now?: Date };

/** `YYYY-MM-DD` moved by whole days; calendar arithmetic, no time zone. */
function shiftDay(date: string, days: number): string {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

function share(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

function pair<T>(current: T, previous: T) {
  return { current, previous };
}

/** 1…`days`: the period's days, counted back from its end. */
function periodDays(days: number): number[] {
  return Array.from({ length: days }, (_, index) => index + 1);
}

/** What the headline numbers and the dashboard are both built from. */
async function measure(input: Input) {
  const { days, timeZone } = input;
  const scope: MetricsScope = {
    today: await readToday(input.now ?? new Date(), timeZone),
    timeZone,
    excludedUserIds: config.market.adminUserIds,
  };
  const [activeDays, signups, conversations] = await Promise.all([
    readActiveDays(scope, activityWindowDays(days)),
    readSignups(scope, days),
    readNewConversations(scope, days),
  ]);
  // The period, plus the last day of the one before it.
  const byDay = countActiveUsers(activeDays, periodDays(days + 1));
  // The daily average must come from days the monthly count covers, or it can
  // exceed it: a 90-day range uses the last 30 of its days.
  const averaged = Math.min(days, MONTH_DAYS);
  // One row per person and day, so counting rows adds up the daily actives.
  const averageDau = (from: number) =>
    activeDays.filter(
      (row) => row.daysAgo >= from && row.daysAgo < from + averaged,
    ).length / averaged;
  const last = byDay.get(1)!;
  const before = byDay.get(days + 1)!;
  const stickiness = (from: number, end: DayCounts) =>
    end.mau === 0 ? null : averageDau(from) / end.mau;
  const started = (period: NewConversationRow["period"]) => {
    const row = conversations.find((entry) => entry.period === period);
    return {
      row,
      started: row?.started ?? 0,
      singleTurn: row?.one ?? 0,
      multiTurn: row ? row.started - row.one : 0,
      deep: row ? row.fiveToNine + row.tenOrMore : 0,
    };
  };
  const current = started("current");
  const previous = started("previous");

  const response: AdminMetricsCoreResponse = {
    range: {
      days,
      timeZone,
      from: shiftDay(scope.today, -days),
      to: shiftDay(scope.today, -1),
    },
    core: {
      dau: pair(last.dau, before.dau),
      wau: pair(last.wau, before.wau),
      mau: pair(last.mau, before.mau),
      stickiness: pair(stickiness(1, last), stickiness(days + 1, before)),
      longTerm: pair(last.longTerm, before.longTerm),
      signups: pair(signups.current, signups.previous),
      verifiedSignups: signups.verified,
      newConversations: pair(current.started, previous.started),
      multiTurnConversations: pair(current.multiTurn, previous.multiTurn),
      multiTurnShare: pair(
        share(current.multiTurn, current.started),
        share(previous.multiTurn, previous.started),
      ),
    },
  };
  return { response, scope, activeDays, byDay, current, previous };
}

export async function getAdminMetricsCore(
  input: Input,
): Promise<AdminMetricsCoreResponse> {
  return (await measure(input)).response;
}

export async function getAdminUserMetrics(
  input: Input,
): Promise<AdminMetricsUsersResponse> {
  const { days } = input;
  const { response, scope, activeDays, byDay, current, previous } =
    await measure(input);
  const [daily, traffic, segments, activation, retention, other] =
    await Promise.all([
      readDailyNewConversations(scope, days),
      readConversationTraffic(scope, days),
      readSegments(scope),
      readActivation(scope, days),
      readRetention(scope),
      readOtherUsage(scope, days),
    ]);
  const startedOn = new Map(daily.map((entry) => [entry.date, entry]));
  const senders = (from: number) =>
    countUsersBetween(activeDays, from, from + days - 1);
  const perSender = (conversations: number, from: number) => {
    const people = senders(from);
    return people === 0 ? null : conversations / people;
  };
  const failureRate = (failed: number, completed: number) =>
    share(failed, failed + completed);

  return {
    ...response,
    daily: periodDays(days)
      .reverse()
      .map((daysAgo) => {
        const date = shiftDay(scope.today, -daysAgo);
        return {
          date,
          ...byDay.get(daysAgo)!,
          newConversations: startedOn.get(date)?.started ?? 0,
          multiTurnConversations: startedOn.get(date)?.multiTurn ?? 0,
        };
      }),
    segments,
    activation,
    retention,
    conversations: {
      active: pair(traffic.activeCurrent, traffic.activePrevious),
      turns: pair(traffic.turnsCurrent, traffic.turnsPrevious),
      singleTurn: pair(current.singleTurn, previous.singleTurn),
      multiTurn: pair(current.multiTurn, previous.multiTurn),
      deep: pair(current.deep, previous.deep),
      averageTurns: pair(
        current.row?.averageTurns ?? null,
        previous.row?.averageTurns ?? null,
      ),
      medianTurns: current.row?.medianTurns ?? null,
      perActiveUser: pair(
        perSender(current.started, 1),
        perSender(previous.started, days + 1),
      ),
    },
    turnDistribution: {
      one: current.row?.one ?? 0,
      two: current.row?.two ?? 0,
      threeToFour: current.row?.threeToFour ?? 0,
      fiveToNine: current.row?.fiveToNine ?? 0,
      tenOrMore: current.row?.tenOrMore ?? 0,
    },
    other: {
      sources: pair(other.sourcesCurrent, other.sourcesPrevious),
      artifacts: pair(other.artifactsCurrent, other.artifactsPrevious),
      runFailureRate: pair(
        failureRate(other.failedCurrent, other.completedCurrent),
        failureRate(other.failedPrevious, other.completedPrevious),
      ),
      automatedConversations: pair(
        other.automatedCurrent,
        other.automatedPrevious,
      ),
    },
  };
}
