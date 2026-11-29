import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, test, vi } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The suspend service against real PostgreSQL: suspension records, Better Auth
 * session deletion (and the device-access hook it fires), OAuth token cleanup,
 * local-device teardown, and stopping the user's own live chat runs. One
 * isolated database is shared; each test scopes its rows by fresh ids. Needs a
 * database; runs under vitest.database.config.ts (pnpm test:database).
 *
 * The chat-run stream manager is the one piece that needs Redis, not Postgres,
 * so it is stubbed — stopRun then runs entirely against the database, which is
 * what this suite exercises.
 */

vi.mock("../threads/durable/stream-manager", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../threads/durable/stream-manager")
  >()),
  chatRunStreamManager: {
    appendStop: vi.fn().mockResolvedValue(0),
    publishCancel: vi.fn().mockResolvedValue(undefined),
    appendEvent: vi.fn().mockResolvedValue(0),
  },
}));

let schema: typeof import("@sourceweft/db");
let service: typeof import("./service");
let durableRepo: typeof import("../threads/durable/repository");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("suspension_svc");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  service = await import("./service");
  durableRepo = await import("../threads/durable/repository");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

async function insertUser(id: string): Promise<void> {
  await schema.database.query(
    `insert into "user" (id, name, email, "emailVerified")
     values ($1, $1, $2, true)`,
    [id, `${id}@example.test`],
  );
}

async function insertSession(userId: string): Promise<string> {
  const id = randomUUID();
  await schema.database.query(
    `insert into session (id, "userId", "expiresAt", token, "updatedAt")
     values ($1, $2, now() + interval '1 day', $3, now())`,
    [id, userId, `token-${randomUUID()}`],
  );
  return id;
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const result = await schema.database.query<{ n: string }>(sql, params);
  return Number(result.rows[0]?.n ?? 0);
}

const sessionCount = (userId: string) =>
  count(`select count(*)::int as n from session where "userId" = $1`, [userId]);

test("suspending removes sessions, extension tokens, device grants and the live connection", async () => {
  const userId = `svc-${randomUUID()}`;
  await insertUser(userId);
  const sessionId = await insertSession(userId);

  // OAuth tokens (browser extension / MCP), each needs a client to reference.
  const clientId = `client-${randomUUID()}`;
  await schema.database.query(
    `insert into "oauthClient" (id, "clientId", "redirectUris")
     values ($1, $2, '[]'::jsonb)`,
    [randomUUID(), clientId],
  );
  await schema.database.query(
    `insert into "oauthRefreshToken"
       (id, token, "clientId", "userId", "expiresAt", "createdAt", scopes)
     values ($1, $2, $3, $4, now() + interval '1 day', now(), '[]'::jsonb)`,
    [randomUUID(), `refresh-${randomUUID()}`, clientId, userId],
  );
  await schema.database.query(
    `insert into "oauthAccessToken"
       (id, token, "clientId", "userId", "expiresAt", "createdAt", scopes)
     values ($1, $2, $3, $4, now() + interval '1 day', now(), '[]'::jsonb)`,
    [randomUUID(), `access-${randomUUID()}`, clientId, userId],
  );

  // A local computer with an open connection, a pending enrollment and a
  // browser-session grant that the session-delete hook should revoke.
  const deviceId = randomUUID();
  await schema.db.insert(schema.localDevices).values({
    id: deviceId,
    userId,
    name: "Test Mac",
    tokenHash: `device-${randomUUID()}`,
    connectionId: "conn-1",
  });
  await schema.db.insert(schema.localDeviceEnrollments).values({
    tokenHash: `enroll-${randomUUID()}`,
    userId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const accessId = randomUUID();
  await schema.db.insert(schema.localDeviceAccess).values({
    id: accessId,
    userId,
    sessionId,
    deviceId,
    policyRevision: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });

  await service.suspendUser({
    actorUserId: "admin-1",
    targetUserId: userId,
    reason: "spam",
  });

  assert.equal(await sessionCount(userId), 0);
  assert.equal(
    await count(
      `select count(*)::int as n from "oauthRefreshToken" where "userId" = $1`,
      [userId],
    ),
    0,
  );
  assert.equal(
    await count(
      `select count(*)::int as n from "oauthAccessToken" where "userId" = $1`,
      [userId],
    ),
    0,
  );
  assert.equal(
    await count(
      `select count(*)::int as n from local_device_enrollments where user_id = $1`,
      [userId],
    ),
    0,
  );

  const device = await schema.database.query<{
    connectionId: string | null;
    revokedAt: Date | null;
  }>(
    `select connection_id as "connectionId", revoked_at as "revokedAt"
     from local_devices where id = $1`,
    [deviceId],
  );
  assert.equal(device.rows[0]?.connectionId, null);
  // The device itself is not revoked; only its live connection is dropped.
  assert.equal(device.rows[0]?.revokedAt, null);

  // The session-delete hook revoked the browser-session device grant.
  const access = await schema.database.query<{ revokedAt: Date | null }>(
    `select revoked_at as "revokedAt" from local_device_access where id = $1`,
    [accessId],
  );
  assert.ok(access.rows[0]?.revokedAt instanceof Date);
});

async function seedActiveRun(
  userId: string,
  options: { member: boolean },
): Promise<{ runId: string; teamId: string }> {
  await insertUser(userId);
  const teamId = `org-${randomUUID()}`;
  await schema.database.query(
    `insert into organization (id, name, slug, "createdAt")
     values ($1, $2, $3, now())`,
    [teamId, `Org ${teamId}`, teamId],
  );
  const workspaceId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "WS",
    slug: workspaceId,
  });
  // An ordinary member is reachable through resolveWorkspace; a non-member is
  // not, which is exactly the case the owner-gated stop could not reach.
  if (options.member) {
    await schema.db.insert(schema.workspaceMemberships).values({
      workspaceId,
      userId,
      role: "editor",
      source: "guest",
    });
  }
  const threadId = randomUUID();
  await schema.db
    .insert(schema.threads)
    .values({ id: threadId, teamId, workspaceId, title: "T" });
  const run = await durableRepo.createChatThreadRun({
    teamId,
    workspaceId,
    threadId,
    userId,
    mode: "send",
    idempotencyKey: randomUUID(),
    requestJson: { mode: "send", workspaceId, threadId, userId, content: "hi" },
  });
  assert.ok(run);
  return { runId: run.id, teamId };
}

const runStatus = async (runId: string): Promise<string | undefined> =>
  (
    await schema.database.query<{ status: string }>(
      `select status from chat_thread_runs where id = $1`,
      [runId],
    )
  ).rows[0]?.status;

test("suspending stops the user's active chat runs and leaves other users' running", async () => {
  const target = `run-target-${randomUUID()}`;
  const bystander = `run-other-${randomUUID()}`;
  // The target is NOT a member of their run's workspace (removed from the team
  // while the run was queued). The owner-gated stop would 404 on this; stopping
  // by id must still cancel it. The bystander is an ordinary member.
  const targetRun = await seedActiveRun(target, { member: false });
  const bystanderRun = await seedActiveRun(bystander, { member: true });

  await service.suspendUser({
    actorUserId: "admin-1",
    targetUserId: target,
    reason: "abuse",
  });

  assert.equal(await runStatus(targetRun.runId), "cancelled");
  assert.equal(await runStatus(bystanderRun.runId), "queued");
});

test("suspending again re-runs revocation without a second event", async () => {
  const userId = `svc-again-${randomUUID()}`;
  await insertUser(userId);
  await insertSession(userId);

  await service.suspendUser({
    actorUserId: "admin-1",
    targetUserId: userId,
    reason: "spam",
  });
  assert.equal(await sessionCount(userId), 0);

  // A new session appears (e.g. an in-flight sign-in); suspending again must
  // tear it down without recording a second suspension event.
  await insertSession(userId);
  await service.suspendUser({
    actorUserId: "admin-1",
    targetUserId: userId,
    reason: "again",
  });

  assert.equal(await sessionCount(userId), 0);
  assert.equal(
    await count(
      `select count(*)::int as n from platform_admin_events
       where target_user_id = $1 and action = 'user.suspend'`,
      [userId],
    ),
    1,
  );
});
