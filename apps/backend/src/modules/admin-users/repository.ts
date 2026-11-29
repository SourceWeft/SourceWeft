import type {
  AdminUserBillingAccount,
  AdminUserDetailResponse,
  AdminUserLedgerEntry,
  AdminUserListResponse,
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

const DEFAULT_LIMIT = 50;
const LEDGER_LIMIT = 20;

/** Thrown when a list cursor cannot be decoded back into a (createdAt, id) pair. */
export class InvalidAdminUserCursorError extends Error {
  constructor(message = "Invalid admin user list cursor") {
    super(message);
    this.name = "InvalidAdminUserCursorError";
  }
}

/**
 * A search term as a literal inside a LIKE/ILIKE pattern. PostgreSQL's default
 * escape character is the backslash, so `\`, `%` and `_` are escaped and no
 * ESCAPE clause is needed.
 */
function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}

type AdminUserCursor = { createdAt: string; id: string };

/**
 * The cursor carries the raw `"createdAt"::text` (microsecond precision) and
 * the id, so paging never repeats or skips a row even when two rows share a
 * millisecond — `toISOString()` would have truncated the tie-breaker away.
 */
function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify([createdAt, id]), "utf8").toString(
    "base64url",
  );
}

/** `timestamptz::text` in the ISO DateStyle, e.g. `2026-01-01 00:00:00.5+05:30`. */
const TIMESTAMPTZ_TEXT =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?[+-](\d{2})(?::(\d{2})(?::(\d{2}))?)?$/;

/**
 * Whether PostgreSQL will take the text as the timestamp it was cut from. JS
 * date parsing is no guide: it accepts `1`, which `::timestamptz` rejects.
 */
function isTimestamptzText(value: string): boolean {
  const match = TIMESTAMPTZ_TEXT.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second, offsetH, offsetM, offsetS] =
    match.slice(1).map((part) => Number(part ?? 0)) as number[];
  // A day the month does not have rolls over and no longer reads back.
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    year! > 0 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day &&
    hour! <= 23 &&
    minute! <= 59 &&
    second! <= 59 &&
    offsetH! <= 15 &&
    offsetM! <= 59 &&
    offsetS! <= 59
  );
}

function decodeCursor(cursor: string): AdminUserCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new InvalidAdminUserCursorError();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string"
  ) {
    throw new InvalidAdminUserCursorError();
  }
  const [createdAt, id] = parsed;
  if (!isTimestamptzText(createdAt)) {
    throw new InvalidAdminUserCursorError();
  }
  return { createdAt, id };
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

export async function listUsersForAdmin(input: {
  query?: string;
  cursor?: string;
  limit?: number;
}): Promise<AdminUserListResponse> {
  const limit =
    input.limit && input.limit > 0 ? Math.floor(input.limit) : DEFAULT_LIMIT;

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

  if (input.cursor) {
    const cursor = decodeCursor(input.cursor);
    params.push(cursor.createdAt);
    const tsIndex = params.length;
    params.push(cursor.id);
    const idIndex = params.length;
    conditions.push(
      `(u."createdAt", u.id) < ($${tsIndex}::timestamptz, $${idIndex})`,
    );
  }

  params.push(limit + 1);
  const limitIndex = params.length;

  const where =
    conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";

  const result = await database.query<UserRow & { createdAtText: string }>(
    `select
       u.id,
       u.email,
       u.name,
       u.username,
       u."emailVerified",
       u."createdAt",
       u."createdAt"::text as "createdAtText"
     from "user" u
     ${where}
     order by u."createdAt" desc, u.id desc
     limit $${limitIndex}`,
    params,
  );

  const hasMore = result.rows.length > limit;
  const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
  const last = pageRows[pageRows.length - 1];
  // One lookup for the whole page.
  const suspended = await findSuspendedUserIds(pageRows.map((row) => row.id));

  return {
    items: pageRows.map((row) => toSummary(row, suspended.has(row.id))),
    nextCursor:
      hasMore && last ? encodeCursor(last.createdAtText, last.id) : null,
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
