import { database } from "@sourceweft/db";
import { auth } from "../auth/auth";
import { closeLocalConnection } from "../devices/connection-lifecycle";
import { durableChatRunService } from "../threads";

/**
 * Tear down every live way a user can keep acting, for suspension (Issue
 * #783). The suspension row already blocks new access; this ends the access
 * that is already open. It imports auth (never the other way round): `store.ts`
 * stays dependency-free so auth config can read it without a cycle.
 *
 * Idempotent and safe to retry: every step either deletes by user id or acts
 * on a run that is already terminal. A single failure rejects the whole call so
 * the caller leaves the user suspended and retries — nothing here is left
 * half-done on success.
 */

/** Chat run states that are not finished; the terminal ones are left alone. */
const ACTIVE_RUN_STATUSES = [
  "queued",
  "running",
  "cancel_requested",
  "waiting_for_approval",
] as const;

export async function revokeUserAccess(userId: string): Promise<void> {
  // 1. Delete every Better Auth session. This must go through the internal
  //    adapter, not a raw table delete: deleting a session fires the
  //    `session.delete.after` database hook, which runs `revokeSessionDeviceAccess`
  //    for each one. Outside a request there is no open transaction, so the
  //    hook runs (and is awaited) before this resolves.
  await (await auth.$context).internalAdapter.deleteUserSessions(userId);

  // 2. Delete the OAuth tokens behind the browser extension and MCP clients.
  //    Session deletion only nulls their `sessionId` (ON DELETE SET NULL), so
  //    they have to be removed by user id. Refresh tokens first: an access
  //    token's `refreshId` cascades, which also clears client-credentials
  //    access tokens that have no refresh token when deleted next.
  await database.query(`delete from "oauthRefreshToken" where "userId" = $1`, [
    userId,
  ]);
  await database.query(`delete from "oauthAccessToken" where "userId" = $1`, [
    userId,
  ]);

  // 3. Drop every open local-computer connection, then the pending
  //    enrollments. Closing the connection only nulls `connection_id`; the
  //    device row (and its `revoked_at`) is left untouched.
  const devices = await database.query<{ id: string; connectionId: string }>(
    `select id, connection_id as "connectionId"
     from local_devices
     where user_id = $1 and connection_id is not null`,
    [userId],
  );
  for (const device of devices.rows) {
    await closeLocalConnection(device.id, device.connectionId);
  }
  await database.query(
    `delete from local_device_enrollments where user_id = $1`,
    [userId],
  );

  // 4. Stop the user's own chat runs that are still going. Queued work and
  //    in-flight turns are cancelled; a deliverable already being produced is
  //    not interrupted beyond the run's normal stop. A failed stop rejects, so
  //    the whole revocation is retried rather than leaving a run alive.
  const runs = await database.query<{
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
  }>(
    `select
       workspace_id as "workspaceId",
       thread_id as "threadId",
       user_id as "userId",
       idempotency_key as "idempotencyKey"
     from chat_thread_runs
     where user_id = $1 and status = any($2::text[])`,
    [userId, [...ACTIVE_RUN_STATUSES]],
  );
  for (const run of runs.rows) {
    await durableChatRunService.stopRun({
      workspaceId: run.workspaceId,
      threadId: run.threadId,
      userId: run.userId,
      idempotencyKey: run.idempotencyKey,
    });
  }
}
