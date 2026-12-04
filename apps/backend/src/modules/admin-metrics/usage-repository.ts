import { ADMIN_USAGE_USER_LIMIT } from "@sourceweft/contracts";
import {
  includedOrNobody,
  inCurrent,
  inPrevious,
  localDay,
  type MetricsScope,
  oneRow,
  params,
  rows,
  startOfDay,
} from "./sql";

/**
 * Read-only sums behind the usage-and-cost metrics (Issue #828), from the
 * per-call records in `llm_generations` and the metering ledger. Nothing here
 * selects content.
 */

/**
 * One row per finished provider call in the last `days` (a SQL expression).
 * `raw_capture_mode = 'none'` rows are the audit summaries a turn writes on top
 * of its calls; counting them would add the same spend twice.
 */
function calls(days: string): string {
  return `llm_generations g
    where g.raw_capture_mode <> 'none'
      and g.status in ('ok', 'error', 'cancelled')
      and g.started_at >= ${startOfDay(days)} and g.started_at < ${startOfDay("0")}
      and ${includedOrNobody("g.user_id")}`;
}

/** Made on the platform's keys, so the platform pays. */
const PLATFORM = `g.execution_mode is distinct from 'BYOK'`;
const BYOK = `g.execution_mode = 'BYOK'`;
/**
 * A call someone stopped is recorded as an error with this code; it is not a
 * failure.
 */
const FAILED = `g.status = 'error' and g.error_code is distinct from 'CANCELLED'`;

export type UsageTotalsRow = {
  costCurrent: number;
  costPrevious: number;
  callsCurrent: number;
  callsPrevious: number;
  okCurrent: number;
  okPrevious: number;
  errorCurrent: number;
  errorPrevious: number;
  missingCurrent: number;
  missingPrevious: number;
  inputCurrent: number;
  inputPrevious: number;
  outputCurrent: number;
  outputPrevious: number;
  byokCurrent: number;
  byokPrevious: number;
  reportedUsd: number;
  estimatedUsd: number;
  unconfirmedUsd: number;
  pendingCalls: number;
  reconcileFailedCalls: number;
};

export function readUsageTotals(
  scope: MetricsScope,
  days: number,
): Promise<UsageTotalsRow> {
  const now = `${inCurrent("g.started_at")} and ${PLATFORM}`;
  const before = `${inPrevious("g.started_at")} and ${PLATFORM}`;
  const both = (name: string, aggregate: string, filter = "true") =>
    `coalesce(${aggregate} filter (where ${now} and ${filter}), 0)::float8 as "${name}Current",
     coalesce(${aggregate} filter (where ${before} and ${filter}), 0)::float8 as "${name}Previous"`;
  const costWhere = (filter: string) =>
    `coalesce(sum(g.provider_cost_usd) filter (where ${now} and ${filter}), 0)::float8`;
  const reported = `g.provider_cost_status in ('inline', 'settled')`;
  const estimated = `g.provider_cost_status = 'estimated'`;
  return oneRow(
    `select ${both("cost", "sum(g.provider_cost_usd)")},
            ${both("calls", "count(*)")},
            ${both("ok", "count(*)", "g.status = 'ok'")},
            ${both("error", "count(*)", FAILED)},
            ${both("missing", "count(*)", "g.provider_cost_usd is null")},
            ${both("input", "sum(g.input_tokens)")},
            ${both("output", "sum(g.output_tokens)")},
            count(*) filter (where ${inCurrent("g.started_at")} and ${BYOK})::int as "byokCurrent",
            count(*) filter (where ${inPrevious("g.started_at")} and ${BYOK})::int as "byokPrevious",
            ${costWhere(reported)} as "reportedUsd",
            ${costWhere(estimated)} as "estimatedUsd",
            ${costWhere(`(${reported} or ${estimated}) is not true`)} as "unconfirmedUsd",
            count(*) filter (where ${now} and g.provider_cost_status = 'pending')::int as "pendingCalls",
            count(*) filter (where ${now} and g.provider_cost_status = 'reconcile_failed')::int as "reconcileFailedCalls"
       from ${calls("$4::int * 2")}`,
    params(scope, days),
  );
}

export function readDailyUsage(
  scope: MetricsScope,
  days: number,
): Promise<
  { date: string; costUsd: number; calls: number; failedCalls: number }[]
> {
  return rows(
    `select to_char(${localDay("g.started_at")}, 'YYYY-MM-DD') as date,
            coalesce(sum(g.provider_cost_usd), 0)::float8 as "costUsd",
            count(*)::int as calls,
            count(*) filter (where ${FAILED})::int as "failedCalls"
       from ${calls("$4::int")} and ${PLATFORM}
      group by 1`,
    params(scope, days),
  );
}

export type CallGroupRow = {
  calls: number;
  costUsd: number;
  ok: number;
  error: number;
  missingCostCalls: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
};

const PROVIDER = `g.provider`;
const MODEL = `coalesce(g.resolved_provider_model, g.provider_model, g.model_alias)`;
const LATENCY = (fraction: number) =>
  `percentile_cont(${fraction}) within group (order by g.latency_ms) filter (where g.status = 'ok')`;

/** This period's platform calls grouped by the given columns, costliest first. */
function readCallGroups<Key>(
  scope: MetricsScope,
  days: number,
  columns: Record<keyof Key & string, string>,
): Promise<(Key & CallGroupRow)[]> {
  const entries = Object.entries<string>(columns);
  const selected = entries
    .map(([name, expression]) => `${expression} as "${name}"`)
    .join(", ");
  const positions = entries.map((_, index) => index + 1).join(", ");
  return rows<Key & CallGroupRow>(
    `select ${selected},
            count(*)::int as calls,
            coalesce(sum(g.provider_cost_usd), 0)::float8 as "costUsd",
            count(*) filter (where g.status = 'ok')::int as ok,
            count(*) filter (where ${FAILED})::int as error,
            count(*) filter (where g.provider_cost_usd is null)::int as "missingCostCalls",
            ${LATENCY(0.5)} as "p50LatencyMs",
            ${LATENCY(0.95)} as "p95LatencyMs",
            coalesce(sum(g.input_tokens), 0)::float8 as "inputTokens",
            coalesce(sum(g.output_tokens), 0)::float8 as "outputTokens"
       from ${calls("$4::int")} and ${PLATFORM}
      group by ${positions}
      order by "costUsd" desc, calls desc, ${positions}`,
    params(scope, days),
  );
}

export function readProviderUsage(scope: MetricsScope, days: number) {
  return readCallGroups<{ provider: string | null }>(scope, days, {
    provider: PROVIDER,
  });
}

export function readModelUsage(scope: MetricsScope, days: number) {
  return readCallGroups<{ provider: string | null; model: string | null }>(
    scope,
    days,
    { provider: PROVIDER, model: MODEL },
  );
}

export function readOperationUsage(scope: MetricsScope, days: number) {
  return readCallGroups<{ operation: string }>(scope, days, {
    operation: "g.operation",
  });
}

export function readTopSpenders(
  scope: MetricsScope,
  days: number,
): Promise<
  {
    userId: string | null;
    name: string | null;
    email: string | null;
    calls: number;
    costUsd: number;
  }[]
> {
  return rows(
    `with spender as (
       select g.user_id,
              count(*)::int as calls,
              sum(g.provider_cost_usd) as cost
         from ${calls("$4::int")} and ${PLATFORM}
        group by g.user_id
       having sum(g.provider_cost_usd) > 0
        order by cost desc, g.user_id
        limit ${ADMIN_USAGE_USER_LIMIT}
     )
     select s.user_id as "userId", u.name, u.email, s.calls,
            s.cost::float8 as "costUsd"
       from spender s
       left join "user" u on u.id = s.user_id
      order by s.cost desc, s.user_id`,
    params(scope, days),
  );
}

/**
 * Net units metered, by unit and feature. Usage is the `consume` rows and the
 * `refund` rows cost reconciliation writes against them; grants, expiry and
 * payment reversals are other event types.
 */
export function readMeteredUnits(
  scope: MetricsScope,
  days: number,
): Promise<
  {
    unit: "credit" | "page";
    feature: string;
    current: number;
    previous: number;
  }[]
> {
  return rows(
    `select l.unit_type as unit,
            l.feature,
            coalesce(-sum(l.delta) filter (where ${inCurrent("l.created_at")}), 0)::int as current,
            coalesce(-sum(l.delta) filter (where ${inPrevious("l.created_at")}), 0)::int as previous
       from usage_ledgers l
      where l.unit_type in ('credit', 'page')
        and l.event_type in ('consume', 'refund')
        and l.created_at >= ${startOfDay("$4::int * 2")} and l.created_at < ${startOfDay("0")}
        and ${includedOrNobody("l.actor_user_id")}
      group by 1, 2
      order by current desc, 2`,
    params(scope, days),
  );
}
