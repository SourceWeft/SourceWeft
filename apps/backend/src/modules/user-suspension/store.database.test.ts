import assert from "node:assert/strict";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The suspension store against real PostgreSQL. One isolated database is shared
 * across the file; each test uses its own target user ids. The tables carry no
 * foreign key to the auth tables, so no user rows are needed. Needs a database;
 * runs under vitest.database.config.ts (pnpm test:database).
 */

let schema: typeof import("@sourceweft/db");
let store: typeof import("./store");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("user_suspension");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  store = await import("./store");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

type EventRow = {
  actorUserId: string;
  reason: string | null;
  details: unknown;
};

async function events(
  targetUserId: string,
  action: string,
): Promise<EventRow[]> {
  const result = await schema.database.query<EventRow>(
    `select actor_user_id as "actorUserId", reason, details
     from platform_admin_events
     where target_user_id = $1 and action = $2`,
    [targetUserId, action],
  );
  return result.rows;
}

async function eventCount(
  targetUserId: string,
  action: string,
): Promise<number> {
  return (await events(targetUserId, action)).length;
}

test("suspending twice keeps one row and one event", async () => {
  assert.deepEqual(
    await store.suspensionRecord({
      actorUserId: "a",
      targetUserId: "u1",
      reason: "spam",
    }),
    { created: true },
  );
  assert.deepEqual(
    await store.suspensionRecord({
      actorUserId: "b",
      targetUserId: "u1",
      reason: "again",
    }),
    { created: false },
  );

  const suspension = await store.getUserSuspension("u1");
  assert.equal(suspension?.reason, "spam");
  assert.equal(suspension?.suspendedBy, "a");
  assert.ok(suspension?.createdAt instanceof Date);
  assert.equal(await store.isUserSuspended("u1"), true);
  assert.equal(await eventCount("u1", "user.suspend"), 1);
  assert.deepEqual(await events("u1", "user.suspend"), [
    { actorUserId: "a", reason: "spam", details: {} },
  ]);
});

test("lifting removes the row, records once, and lifting nothing records nothing", async () => {
  await store.suspensionRecord({
    actorUserId: "a",
    targetUserId: "u2",
    reason: "spam",
  });

  assert.deepEqual(
    await store.liftSuspensionRecord({ actorUserId: "b", targetUserId: "u2" }),
    { removed: true },
  );
  assert.deepEqual(
    await store.liftSuspensionRecord({
      actorUserId: "b",
      targetUserId: "u2",
      reason: "again",
    }),
    { removed: false },
  );

  assert.equal(await store.isUserSuspended("u2"), false);
  assert.equal(await store.getUserSuspension("u2"), null);
  assert.deepEqual(await events("u2", "user.unsuspend"), [
    { actorUserId: "b", reason: null, details: {} },
  ]);
});

test("a failed event write leaves nobody suspended", async () => {
  await store.suspensionRecord({
    actorUserId: "a",
    targetUserId: "u4",
    reason: "spam",
  });
  // `not valid` skips the existing rows but still refuses every new one.
  await schema.database.query(
    `alter table platform_admin_events
       add constraint no_writes check (false) not valid`,
  );
  try {
    await assert.rejects(
      store.suspensionRecord({
        actorUserId: "a",
        targetUserId: "u3",
        reason: "x",
      }),
      /no_writes/,
    );
    assert.equal(await store.isUserSuspended("u3"), false);

    // The same holds the other way: no event, no lift.
    await assert.rejects(
      store.liftSuspensionRecord({ actorUserId: "a", targetUserId: "u4" }),
      /no_writes/,
    );
    assert.equal(await store.isUserSuspended("u4"), true);
  } finally {
    await schema.database.query(
      `alter table platform_admin_events drop constraint no_writes`,
    );
  }
});

test("findSuspendedUserIds returns only the suspended ones", async () => {
  await store.suspensionRecord({
    actorUserId: "a",
    targetUserId: "u5",
    reason: "spam",
  });

  assert.deepEqual(
    await store.findSuspendedUserIds(["u5", "nobody"]),
    new Set(["u5"]),
  );
  assert.deepEqual(await store.findSuspendedUserIds([]), new Set());
});
