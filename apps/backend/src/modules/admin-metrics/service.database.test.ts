import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import {
  adminMetricsCoreResponseSchema,
  adminMetricsUsersResponseSchema,
  type AdminMetricsDays,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The admin metrics against real PostgreSQL (Issue #828). The metrics are
 * deployment-wide, so this file has its own database and empties it between
 * tests. "Now" is fixed at 2026-03-18 12:00 UTC (a Wednesday). Needs a
 * database; runs under vitest.database.config.ts (pnpm test:database).
 */

const NOW = new Date("2026-03-18T12:00:00Z");
const ADMIN = "metrics-admin";

let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
let schema: typeof import("@sourceweft/db");
let service: typeof import("./service");
const saved = {
  databaseUrl: process.env.DATABASE_URL,
  admins: process.env.MARKET_ADMIN_USER_IDS,
};

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("admin_metrics");
  process.env.DATABASE_URL = isolated.url;
  process.env.MARKET_ADMIN_USER_IDS = ADMIN;
  schema = await import("@sourceweft/db");
  service = await import("./service");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  restore("DATABASE_URL", saved.databaseUrl);
  restore("MARKET_ADMIN_USER_IDS", saved.admins);
});

beforeEach(async () => {
  await schema.database.query("delete from chat_activity");
  await schema.database.query('delete from "user"');
  await schema.database.query("delete from workspaces");
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** Noon UTC, `days` days before the fixed now. */
function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString();
}

async function person(
  id: string,
  createdAt: string = "2025-11-01T12:00:00Z",
  emailVerified = true,
) {
  await schema.database.query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt")
     values ($1, $1, $2, $3, $4::timestamptz)`,
    [id, `${id}@example.test`, emailVerified, createdAt],
  );
  return id;
}

async function sent(
  userId: string,
  sentAt: string,
  options: { threadId?: string; origin?: string } = {},
) {
  await schema.db.insert(schema.chatActivity).values({
    messageId: randomUUID(),
    userId,
    threadId: options.threadId ?? randomUUID(),
    teamId: "team",
    workspaceId: "workspace",
    threadOrigin: options.origin ?? "user",
    sentAt: new Date(sentAt),
  });
}

async function metrics(days: AdminMetricsDays = 7, timeZone = "UTC") {
  return adminMetricsUsersResponseSchema.parse(
    await service.getAdminUserMetrics({ days, timeZone, now: NOW }),
  );
}

test("an empty deployment is all zeros, with every day and week present", async () => {
  const result = await metrics();

  assert.deepEqual(result.range, {
    days: 7,
    timeZone: "UTC",
    from: "2026-03-11",
    to: "2026-03-17",
  });
  assert.deepEqual(result.core.mau, { current: 0, previous: 0 });
  assert.deepEqual(result.core.stickiness, { current: null, previous: null });
  assert.deepEqual(result.core.multiTurnShare, {
    current: null,
    previous: null,
  });
  assert.deepEqual(
    result.daily.map((day) => [day.date, day.dau]),
    [11, 12, 13, 14, 15, 16, 17].map((day) => [`2026-03-${day}`, 0]),
  );
  assert.equal(result.segments.total, 0);
  assert.equal(result.activation.signups, 0);
  assert.deepEqual(
    result.retention.map((cohort) => cohort.weekStart),
    [
      "2026-01-05",
      "2026-01-12",
      "2026-01-19",
      "2026-01-26",
      "2026-02-02",
      "2026-02-09",
      "2026-02-16",
      "2026-02-23",
    ],
  );
  assert.deepEqual(result.conversations.averageTurns, {
    current: null,
    previous: null,
  });
  assert.equal(result.conversations.medianTurns, null);
  assert.deepEqual(result.other.runFailureRate, {
    current: null,
    previous: null,
  });
});

test("days are the viewer's, and today is not part of the period", async () => {
  const user = await person("traveller");
  const thread = randomUUID();
  // 23:59 and 00:01 either side of midnight in Shanghai; both the 17th in UTC.
  await sent(user, "2026-03-17T15:59:00Z", { threadId: thread });
  await sent(user, "2026-03-17T16:01:00Z", { threadId: thread });

  const shanghai = await metrics(7, "Asia/Shanghai");
  assert.equal(shanghai.core.dau.current, 1);
  assert.equal(shanghai.daily.at(-1)?.date, "2026-03-17");
  assert.equal(shanghai.conversations.turns.current, 1);
  // Turns are counted to now, so today's message still makes it multi-turn.
  assert.equal(shanghai.conversations.multiTurn.current, 1);

  const utc = await metrics(7, "UTC");
  assert.equal(utc.conversations.turns.current, 2);

  // In Los Angeles both fall on the 17th too, and today starts later.
  const west = await metrics(7, "America/Los_Angeles");
  assert.equal(west.conversations.turns.current, 2);
});

test("administrators are left out of every count", async () => {
  await person(ADMIN, daysAgo(3));
  await sent(ADMIN, daysAgo(1));
  await person("member", daysAgo(3));

  const result = await metrics();

  assert.equal(result.core.signups.current, 1);
  assert.equal(result.core.dau.current, 0);
  assert.equal(result.core.newConversations.current, 0);
  assert.equal(result.segments.total, 1);
  assert.equal(result.activation.firstMessage, 0);
});

test("each registered person falls in exactly one segment", async () => {
  await person("never");
  await person("dormant");
  await sent("dormant", daysAgo(40));
  await person("long-term");
  for (const day of [1, 8, 15]) await sent("long-term", daysAgo(day));
  await person("new", daysAgo(5));
  await sent("new", daysAgo(1));
  await person("returning");
  await sent("returning", daysAgo(2));
  await sent("returning", daysAgo(40));
  await person("occasional");
  await sent("occasional", daysAgo(10));
  // Registered today, so not yet part of the period.
  await person("today", NOW.toISOString());

  const result = await metrics();

  assert.deepEqual(result.segments, {
    total: 6,
    longTerm: 1,
    new: 1,
    returning: 1,
    occasional: 1,
    dormant: 1,
    never: 1,
  });
  assert.equal(result.core.longTerm.current, 1);
});

test("activation follows each sign-up through its first seven days", async () => {
  await person("keen", "2026-03-11T01:00:00Z");
  const thread = randomUUID();
  await sent("keen", "2026-03-11T02:00:00Z", { threadId: thread });
  await sent("keen", "2026-03-11T03:00:00Z", { threadId: thread });
  await sent("keen", "2026-03-12T03:00:00Z");
  await person("silent", "2026-03-12T01:00:00Z", false);
  // Signed up in the 30-day range; first wrote on the tenth day.
  await person("late", "2026-03-01T01:00:00Z");
  await sent("late", "2026-03-10T01:00:00Z");

  const week = await metrics(7);
  assert.deepEqual(week.activation, {
    signups: 2,
    verified: 1,
    firstMessage: 1,
    multiTurn: 1,
    returned: 1,
  });
  assert.equal(week.core.verifiedSignups, 1);

  const month = await metrics(30);
  assert.equal(month.activation.signups, 3);
  assert.equal(month.activation.firstMessage, 1);
});

test("retention counts the weeks after signing up and leaves unfinished ones blank", async () => {
  // The week of Monday 23 February: one following week is over for all of it.
  await person("stayed", "2026-02-23T02:00:00Z");
  await person("left", "2026-02-24T02:00:00Z");
  await sent("stayed", "2026-02-23T03:00:00Z");
  await sent("stayed", "2026-03-03T03:00:00Z");

  const result = await metrics();
  const cohort = result.retention.at(-1)!;

  assert.equal(cohort.weekStart, "2026-02-23");
  assert.equal(cohort.size, 2);
  assert.deepEqual(cohort.retained, [
    1,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ]);
  // Each older week has one more finished week, up to all eight.
  assert.deepEqual(
    result.retention.map(
      (week) => week.retained.filter((value) => value !== null).length,
    ),
    [8, 7, 6, 5, 4, 3, 2, 1],
  );
});

test("conversations are counted by when they started and how long they ran", async () => {
  const user = await person("talker");
  for (const turns of [1, 2, 4, 6, 11]) {
    const thread = randomUUID();
    for (let turn = 0; turn < turns; turn++) {
      await sent(user, daysAgo(2), { threadId: thread });
    }
  }
  const older = randomUUID();
  await sent(user, daysAgo(9), { threadId: older });
  await sent(user, daysAgo(3), { threadId: older });
  const helper = await person("helper");
  // Not a conversation the person started, but they were there.
  await sent(helper, daysAgo(1), { origin: "subagent" });

  const result = await metrics();

  assert.deepEqual(result.core.newConversations, { current: 5, previous: 1 });
  assert.deepEqual(result.conversations.active, { current: 6, previous: 1 });
  assert.deepEqual(result.conversations.turns, { current: 25, previous: 1 });
  assert.deepEqual(result.conversations.singleTurn, {
    current: 1,
    previous: 0,
  });
  assert.deepEqual(result.conversations.multiTurn, { current: 4, previous: 1 });
  assert.deepEqual(result.conversations.deep, { current: 2, previous: 0 });
  assert.equal(result.conversations.averageTurns.current, 4.8);
  assert.equal(result.conversations.medianTurns, 4);
  assert.deepEqual(result.turnDistribution, {
    one: 1,
    two: 1,
    threeToFour: 1,
    fiveToNine: 1,
    tenOrMore: 1,
  });
  assert.equal(result.conversations.perActiveUser.current, 2.5);
  assert.deepEqual(result.core.multiTurnShare, { current: 0.8, previous: 1 });
  assert.equal(
    result.daily.find((day) => day.date === "2026-03-16")?.newConversations,
    5,
  );
});

test("stickiness over 90 days averages the days its monthly count covers", async () => {
  // Two busy people who left a month ago, and one who wrote yesterday.
  await person("gone-a");
  await person("gone-b");
  for (let day = 31; day <= 90; day++) {
    await sent("gone-a", daysAgo(day));
    await sent("gone-b", daysAgo(day));
  }
  await person("here");
  await sent("here", daysAgo(1));

  const { core } = await metrics(90);

  assert.equal(core.mau.current, 1);
  assert.equal(core.stickiness.current, 1 / 30);
  assert.ok((core.stickiness.previous ?? 0) <= 1);
});

test("the headline numbers are the dashboard's", async () => {
  const user = await person("member", daysAgo(3));
  await sent(user, daysAgo(1));

  const core = adminMetricsCoreResponseSchema.parse(
    await service.getAdminMetricsCore({ days: 7, timeZone: "UTC", now: NOW }),
  );
  const full = await metrics();

  assert.deepEqual(core, { range: full.range, core: full.core });
  assert.equal(core.core.stickiness.current, 1 / 7);
});

test("other usage counts what still exists", async () => {
  const user = await person("builder");
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Metrics",
    slug: workspaceId,
  });
  const base = { teamId, workspaceId };
  const at = new Date(daysAgo(2));
  const threadId = randomUUID();
  await schema.db.insert(schema.threads).values({
    ...base,
    id: threadId,
    title: "Nightly",
    createdBy: user,
    origin: "scheduled",
    createdAt: at,
  });
  await schema.db.insert(schema.sources).values({
    ...base,
    id: randomUUID(),
    title: "Source",
    createdBy: user,
    createdAt: at,
  });
  // One made by the person, one that never produced anything, one an admin's.
  for (const [createdBy, currentVersionNo] of [
    [user, 1],
    [user, 0],
    [ADMIN, 1],
  ] as const) {
    await schema.db.insert(schema.artifacts).values({
      ...base,
      id: randomUUID(),
      artifactType: "report",
      createdBy,
      currentVersionNo,
      createdAt: at,
    });
  }
  for (const status of ["completed", "completed", "completed", "failed"]) {
    const id = randomUUID();
    await schema.db.insert(schema.chatThreadRuns).values({
      ...base,
      id,
      threadId,
      userId: user,
      idempotencyKey: id,
      streamKey: id,
      mode: "send",
      status: status as "completed" | "failed",
      finishedAt: at,
    });
  }

  const { other } = await metrics();

  assert.deepEqual(other.sources, { current: 1, previous: 0 });
  assert.deepEqual(other.artifacts, { current: 1, previous: 0 });
  assert.deepEqual(other.runFailureRate, { current: 0.25, previous: null });
  assert.deepEqual(other.automatedConversations, { current: 1, previous: 0 });
});
