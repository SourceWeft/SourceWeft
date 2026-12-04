import {
  ADMIN_USAGE_MODEL_LIMIT,
  type AdminMetricsQuery,
  type AdminMetricsUsageResponse,
} from "@sourceweft/contracts";
import { pair, periodDays, periodRange, share, shiftDay } from "./period";
import { readToday } from "./repository";
import type { MetricsScope } from "./sql";
import {
  type CallGroupRow,
  readDailyUsage,
  readMeteredUnits,
  readModelUsage,
  readOperationUsage,
  readProviderUsage,
  readTopSpenders,
  readUsageTotals,
} from "./usage-repository";

/**
 * Usage and cost for administrators (Issue #828). Unlike the user numbers,
 * administrators are included: what their calls cost is spent all the same.
 */

type Input = AdminMetricsQuery & {
  now?: Date;
  /** How this deployment meters users, or `null` when it does not. */
  billingMode: "shadow" | "enforced" | null;
};

function failedShare(error: number, ok: number): number | null {
  return share(error, error + ok);
}

function callGroup<Row extends CallGroupRow>(row: Row) {
  const { ok, error, ...rest } = row;
  return { ...rest, failedShare: failedShare(error, ok) };
}

export async function getAdminUsageMetrics(
  input: Input,
): Promise<AdminMetricsUsageResponse> {
  const { days, timeZone, billingMode } = input;
  const scope: MetricsScope = {
    today: await readToday(input.now ?? new Date(), timeZone),
    timeZone,
    excludedUserIds: [],
  };
  const [totals, daily, providers, models, operations, users, units] =
    await Promise.all([
      readUsageTotals(scope, days),
      readDailyUsage(scope, days),
      readProviderUsage(scope, days),
      readModelUsage(scope, days),
      readOperationUsage(scope, days),
      readTopSpenders(scope, days),
      billingMode ? readMeteredUnits(scope, days) : Promise.resolve([]),
    ]);

  const spentOn = new Map(daily.map((entry) => [entry.date, entry]));
  const rest = models.slice(ADMIN_USAGE_MODEL_LIMIT);
  const metered = (unit: "credit" | "page") => {
    const byFeature = units
      .filter((row) => row.unit === unit)
      .map(({ feature, current, previous }) => ({
        feature,
        current,
        previous,
      }));
    return {
      total: pair(
        byFeature.reduce((sum, row) => sum + row.current, 0),
        byFeature.reduce((sum, row) => sum + row.previous, 0),
      ),
      byFeature,
    };
  };

  return {
    range: periodRange(scope.today, days, timeZone),
    totals: {
      costUsd: pair(totals.costCurrent, totals.costPrevious),
      calls: pair(totals.callsCurrent, totals.callsPrevious),
      failedShare: pair(
        failedShare(totals.errorCurrent, totals.okCurrent),
        failedShare(totals.errorPrevious, totals.okPrevious),
      ),
      missingCostCalls: pair(totals.missingCurrent, totals.missingPrevious),
      inputTokens: pair(totals.inputCurrent, totals.inputPrevious),
      outputTokens: pair(totals.outputCurrent, totals.outputPrevious),
      byokCalls: pair(totals.byokCurrent, totals.byokPrevious),
    },
    costBasis: {
      reportedUsd: totals.reportedUsd,
      estimatedUsd: totals.estimatedUsd,
      unconfirmedUsd: totals.unconfirmedUsd,
      pendingCalls: totals.pendingCalls,
      reconcileFailedCalls: totals.reconcileFailedCalls,
    },
    daily: periodDays(days)
      .reverse()
      .map((daysAgo) => {
        const date = shiftDay(scope.today, -daysAgo);
        return (
          spentOn.get(date) ?? { date, costUsd: 0, calls: 0, failedCalls: 0 }
        );
      }),
    providers: providers.map(callGroup),
    models: models.slice(0, ADMIN_USAGE_MODEL_LIMIT).map(callGroup),
    otherModels: {
      models: rest.length,
      calls: rest.reduce((sum, row) => sum + row.calls, 0),
      costUsd: rest.reduce((sum, row) => sum + row.costUsd, 0),
    },
    operations: operations.map(callGroup),
    users,
    billing: billingMode
      ? {
          mode: billingMode,
          credits: metered("credit"),
          pages: metered("page"),
        }
      : null,
  };
}
