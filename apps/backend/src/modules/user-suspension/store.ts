import { randomUUID } from "node:crypto";
import { database } from "@sourceweft/db";
import { ACCOUNT_SUSPENDED_CODE } from "./codes";

/**
 * Who is suspended, and the admin event that goes with each change (Issue
 * #783). Auth, API and worker code all read this, so it imports nothing but the
 * database package, node built-ins and the code constant: no import cycle.
 *
 * Nothing here catches a query error. A lookup that fails throws; it never
 * reads as "not suspended".
 */

export { ACCOUNT_SUSPENDED_CODE };

/** Not cached: a suspension applies from the next check. */
export async function isUserSuspended(userId: string): Promise<boolean> {
  const result = await database.query(
    `select 1 from user_suspensions where user_id = $1`,
    [userId],
  );
  return result.rows.length > 0;
}

export async function findSuspendedUserIds(
  userIds: string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const result = await database.query<{ userId: string }>(
    `select user_id as "userId"
     from user_suspensions
     where user_id = any($1::text[])`,
    [userIds],
  );
  return new Set(result.rows.map((row) => row.userId));
}

export async function getUserSuspension(
  userId: string,
): Promise<{ reason: string; suspendedBy: string; createdAt: Date } | null> {
  const result = await database.query<{
    reason: string;
    suspendedBy: string;
    createdAt: Date;
  }>(
    `select reason, suspended_by as "suspendedBy", created_at as "createdAt"
     from user_suspensions
     where user_id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

/**
 * Run one change to `user_suspensions` and, only if it touched a row, record the
 * admin event, in one transaction: neither is ever stored without the other.
 */
async function changeWithEvent(
  change: { text: string; values: unknown[] },
  event: {
    actorUserId: string;
    targetUserId: string;
    action: "user.suspend" | "user.unsuspend";
    reason: string | null;
  },
): Promise<boolean> {
  const client = await database.connect();
  let unusable: Error | undefined;
  try {
    await client.query("begin");
    const changed = (await client.query(change.text, change.values)).rowCount;
    if (changed) {
      await client.query(
        `insert into platform_admin_events
           (id, actor_user_id, target_user_id, action, reason)
         values ($1, $2, $3, $4, $5)`,
        [
          randomUUID(),
          event.actorUserId,
          event.targetUserId,
          event.action,
          event.reason,
        ],
      );
    }
    await client.query("commit");
    return Boolean(changed);
  } catch (error) {
    // The first failure is the one to report. A connection that cannot even
    // roll back is discarded instead of going back to the pool.
    await client.query("rollback").catch((rollbackError: Error) => {
      unusable = rollbackError;
    });
    throw error;
  } finally {
    client.release(unusable);
  }
}

/** Suspending an already suspended user keeps the original row and reason. */
export async function suspensionRecord(input: {
  actorUserId: string;
  targetUserId: string;
  reason: string;
}): Promise<{ created: boolean }> {
  const created = await changeWithEvent(
    {
      text: `insert into user_suspensions (user_id, reason, suspended_by)
             values ($1, $2, $3)
             on conflict do nothing`,
      values: [input.targetUserId, input.reason, input.actorUserId],
    },
    { ...input, action: "user.suspend" },
  );
  return { created };
}

export async function liftSuspensionRecord(input: {
  actorUserId: string;
  targetUserId: string;
  reason?: string;
}): Promise<{ removed: boolean }> {
  const removed = await changeWithEvent(
    {
      text: `delete from user_suspensions where user_id = $1`,
      values: [input.targetUserId],
    },
    {
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
      action: "user.unsuspend",
      reason: input.reason ?? null,
    },
  );
  return { removed };
}
