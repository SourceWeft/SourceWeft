import type {
  AdminUserBillingAccount,
  AdminUserDetailResponse,
  AdminUserLedgerEntry,
  AdminUserListQuery,
  AdminUserListResponse,
  AdminUserSort,
  AdminUserSummary,
  AdminUserTeam,
  PlanFamily,
} from "@sourceweft/contracts";
import { database } from "@sourceweft/db";
import { parseSourceweftOrganizationKind } from "../auth/organization-metadata";
import { isMarketAdmin } from "../market/admin";
import {
  findSuspendedUserIds,
  getUserSuspension,
} from "../user-suspension/store";

/**
 * Read-only queries behind the admin "registered users" list and detail views
 * (Issue #783). Better Auth owns `user`, `account`, `session`, `organization`
 * and `member` (quoted camelCase columns); the billing tables are ours
 * (snake_case). Every query names its columns — no `select *` — so a secret
 * column (a password hash, an OAuth token, a session token) can never leak
 * into an admin payload by accident. Times leave here as ISO 8601 strings.
 */

const LEDGER_LIMIT = 20;

/**
 * A search term as a literal inside a LIKE/ILIKE pattern. PostgreSQL's default
 * escape character is the backslash, so `\`, `%` and `_` are escaped and no
 * ESCAPE clause is needed.
 */
function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}

type UserRow = {
  id: string;
  email: string;
  name: string | null;
  username: string | null;
  emailVerified: boolean;
  createdAt: Date;
};

/** Email-link and email-code sign-ups store `""` where there is no name. */
function blankToNull(value: string | null): string | null {
  return value?.trim() ? value : null;
}

function toSummary(row: UserRow, suspended: boolean): AdminUserSummary {
  return {
    id: row.id,
    email: row.email,
    name: blankToNull(row.name),
    username: blankToNull(row.username),
    emailVerified: row.emailVerified,
    createdAt: row.createdAt.toISOString(),
    isAdmin: isMarketAdmin(row.id),
    suspended,
  };
}

/** The only text that reaches `order by`: input picks a key, never SQL. */
const SORT_COLUMNS: Record<AdminUserSort, string> = {
  createdAt: 'u."createdAt"',
  email: "u.email",
  lastSeenAt: 'seen."lastSeenAt"',
};

/** A user's plan is the highest one among their billing accounts. */
const PLAN_RANKS: Record<PlanFamily, number> = {
  individual_free: 0,
  individual_pro: 1,
  team_standard: 2,
  team_premium: 3,
  enterprise_usage: 4,
};

/** The ranks as `case` arms: the constants above, never input. */
const PLAN_RANK_ARMS = Object.entries(PLAN_RANKS)
  .map(([family, rank]) => `when '${family}' then ${rank}`)
  .join(" ");

/** The filters, shared by the count and the page so the two always agree. */
function buildListFilter(input: AdminUserListQuery): {
  where: string;
  params: unknown[];
} {
  const conditions: string[] = [];
  const params: unknown[] = [];

  const trimmedQuery = input.query?.trim();
  if (trimmedQuery) {
    params.push(`%${escapeLikePattern(trimmedQuery)}%`);
    const likeIndex = params.length;
    params.push(trimmedQuery);
    const exactIndex = params.length;
    conditions.push(
      `(u.email ilike $${likeIndex} or u.username ilike $${likeIndex} or u.id = $${exactIndex})`,
    );
  }

  if (input.status) {
    const negation = input.status === "active" ? "not " : "";
    conditions.push(
      `${negation}exists (select 1 from user_suspensions x where x.user_id = u.id)`,
    );
  }

  if (input.verified) {
    params.push(input.verified === "true");
    conditions.push(`u."emailVerified" = $${params.length}`);
  }

  if (input.plan) {
    // No billing account reads as the free plan.
    params.push(PLAN_RANKS[input.plan]);
    conditions.push(
      `coalesce((select max(case b.plan_family ${PLAN_RANK_ARMS} else 0 end)
         from billing_accounts b where b.user_id = u.id), 0) = $${params.length}`,
    );
  }

  return {
    where: conditions.length > 0 ? `where ${conditions.join(" and ")}` : "",
    params,
  };
}

export async function listUsersForAdmin(
  input: AdminUserListQuery,
): Promise<Omit<AdminUserListResponse, "billingAvailable">> {
  const { page, pageSize } = input;
  const { where, params } = buildListFilter(input);
  const direction = input.order === "asc" ? "asc" : "desc";

  const [counted, result] = await Promise.all([
    database.query<{ total: number }>(
      `select count(*)::int as total
       from "user" u
       ${where}`,
      params,
    ),
    database.query<UserRow & { lastSeenAt: Date | null }>(
      `select
         u.id,
         u.email,
         u.name,
         u.username,
         u."emailVerified",
         u."createdAt",
         seen."lastSeenAt"
       from "user" u
       left join lateral (
         select max(s."updatedAt") as "lastSeenAt"
         from session s
         where s."userId" = u.id
       ) seen on true
       ${where}
       order by ${SORT_COLUMNS[input.sort]} ${direction} nulls last, u.id ${direction}
       limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize],
    ),
  ]);

  // One lookup for the whole page.
  const suspended = await findSuspendedUserIds(
    result.rows.map((row) => row.id),
  );

  return {
    items: result.rows.map((row) => ({
      ...toSummary(row, suspended.has(row.id)),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    })),
    total: counted.rows[0]?.total ?? 0,
    page,
    pageSize,
  };
}

async function loadSignInMethods(userId: string): Promise<string[]> {
  const result = await database.query<{ providerId: string }>(
    `select distinct a."providerId"
     from account a
     where a."userId" = $1
     order by a."providerId"`,
    [userId],
  );
  return result.rows.map((row) => row.providerId);
}

async function loadLastSeenAt(userId: string): Promise<string | null> {
  const result = await database.query<{ lastSeenAt: Date | null }>(
    `select max(s."updatedAt") as "lastSeenAt"
     from session s
     where s."userId" = $1`,
    [userId],
  );
  const value = result.rows[0]?.lastSeenAt ?? null;
  return value ? value.toISOString() : null;
}

async function loadTeams(userId: string): Promise<AdminUserTeam[]> {
  const result = await database.query<{
    teamId: string;
    name: string;
    metadata: string | null;
    role: string;
  }>(
    `select
       m."organizationId" as "teamId",
       o.name,
       o.metadata,
       m.role
     from member m
     join organization o on o.id = m."organizationId"
     where m."userId" = $1
     order by o."createdAt" asc, m."organizationId" asc`,
    [userId],
  );
  return result.rows.map((row) => ({
    teamId: row.teamId,
    name: row.name,
    // Only a personal org is tagged explicitly; anything else is a team.
    kind: parseSourceweftOrganizationKind(row.metadata) ?? "team",
    role: row.role,
  }));
}

async function loadBillingAccounts(
  userId: string,
): Promise<AdminUserBillingAccount[]> {
  const result = await database.query<{
    teamId: string;
    planFamily: PlanFamily;
    cycleSource: string;
    cycleEndAt: Date;
    monthlyCreditsBalance: number;
    addOnCreditsBalance: number;
    creditsReserved: number;
    creditsConsumedThisCycle: number;
  }>(
    `select
       team_id as "teamId",
       plan_family as "planFamily",
       cycle_source as "cycleSource",
       cycle_end_at as "cycleEndAt",
       monthly_credits_balance as "monthlyCreditsBalance",
       add_on_credits_balance as "addOnCreditsBalance",
       credits_reserved as "creditsReserved",
       credits_consumed_this_cycle as "creditsConsumedThisCycle"
     from billing_accounts
     where user_id = $1
     order by team_id asc`,
    [userId],
  );
  return result.rows.map((row) => ({
    teamId: row.teamId,
    planFamily: row.planFamily,
    cycleSource: row.cycleSource,
    cycleEndAt: row.cycleEndAt.toISOString(),
    monthlyCreditsBalance: row.monthlyCreditsBalance,
    addOnCreditsBalance: row.addOnCreditsBalance,
    creditsReserved: row.creditsReserved,
    creditsConsumedThisCycle: row.creditsConsumedThisCycle,
  }));
}

async function loadBillingLedger(
  userId: string,
): Promise<AdminUserLedgerEntry[]> {
  // The ledger attributes every line to the member whose allocation row it
  // moves (see enterprise/billing/src/server/ledger.ts), so a user's own
  // activity is exactly the rows whose actor is that user.
  const result = await database.query<{
    id: string;
    teamId: string;
    eventType: string;
    unitType: string;
    delta: number;
    balanceAfter: number;
    feature: string;
    createdAt: Date;
  }>(
    `select
       id,
       team_id as "teamId",
       event_type as "eventType",
       unit_type as "unitType",
       delta,
       balance_after as "balanceAfter",
       feature,
       created_at as "createdAt"
     from usage_ledgers
     where actor_user_id = $1
     order by created_at desc, id desc
     limit ${LEDGER_LIMIT}`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    teamId: row.teamId,
    eventType: row.eventType,
    unitType: row.unitType,
    delta: row.delta,
    balanceAfter: row.balanceAfter,
    feature: row.feature,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function getUserForAdmin(
  userId: string,
  options: { includeBilling: boolean },
): Promise<AdminUserDetailResponse | null> {
  const userResult = await database.query<UserRow>(
    `select
       u.id,
       u.email,
       u.name,
       u.username,
       u."emailVerified",
       u."createdAt"
     from "user" u
     where u.id = $1
     limit 1`,
    [userId],
  );
  const userRow = userResult.rows[0];
  if (!userRow) {
    return null;
  }

  const [signInMethods, lastSeenAt, teams, billing, suspension] =
    await Promise.all([
      loadSignInMethods(userId),
      loadLastSeenAt(userId),
      loadTeams(userId),
      options.includeBilling
        ? Promise.all([loadBillingAccounts(userId), loadBillingLedger(userId)])
        : Promise.resolve(null),
      getUserSuspension(userId),
    ]);

  return {
    user: toSummary(userRow, suspension !== null),
    signInMethods,
    lastSeenAt,
    teams,
    billing: billing ? { accounts: billing[0], ledger: billing[1] } : null,
    suspension: suspension
      ? {
          reason: suspension.reason,
          suspendedBy: suspension.suspendedBy,
          createdAt: suspension.createdAt.toISOString(),
        }
      : null,
  };
}
