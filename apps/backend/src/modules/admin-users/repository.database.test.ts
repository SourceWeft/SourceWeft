import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, test } from "vitest";
import {
  type AdminUserListQuery,
  adminUserDetailResponseSchema,
  adminUserListQuerySchema,
  adminUserListResponseSchema,
  type PlanFamily,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The read-only admin user queries against real PostgreSQL. One isolated
 * database is shared across the file; every list assertion is scoped by a
 * distinct search term so the tests never read one another's rows. Secrets
 * (password hashes, OAuth tokens, session tokens) are planted on purpose to
 * prove they never reach an admin payload. ISO 8601 times are asserted
 * directly. Needs a database; runs under vitest.database.config.ts (pnpm test:database).
 */

let schema: typeof import("@sourceweft/db");
let repo: typeof import("./repository");
let suspensions: typeof import("../user-suspension/store");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("admin_users");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  repo = await import("./repository");
  suspensions = await import("../user-suspension/store");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

async function insertUser(options: {
  id?: string;
  email: string;
  name?: string;
  createdAt?: string;
  emailVerified?: boolean;
}): Promise<string> {
  const id = options.id ?? `user-${randomUUID()}`;
  const name = options.name ?? options.email;
  const emailVerified = options.emailVerified ?? true;
  if (options.createdAt) {
    await schema.database.query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt")
       values ($1, $2, $3, $4, $5::timestamptz)`,
      [id, name, options.email, emailVerified, options.createdAt],
    );
  } else {
    await schema.database.query(
      `insert into "user" (id, name, email, "emailVerified")
       values ($1, $2, $3, $4)`,
      [id, name, options.email, emailVerified],
    );
  }
  return id;
}

async function insertAccount(options: {
  userId: string;
  providerId: string;
  accountId: string;
  password?: string;
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
}): Promise<void> {
  await schema.database.query(
    `insert into account (
       id, "accountId", "providerId", "userId", "updatedAt",
       password, "accessToken", "refreshToken", "idToken"
     ) values ($1, $2, $3, $4, now(), $5, $6, $7, $8)`,
    [
      randomUUID(),
      options.accountId,
      options.providerId,
      options.userId,
      options.password ?? null,
      options.accessToken ?? null,
      options.refreshToken ?? null,
      options.idToken ?? null,
    ],
  );
}

async function insertSession(options: {
  userId: string;
  token: string;
  updatedAt?: string;
}): Promise<void> {
  await schema.database.query(
    // "updatedAt" is required and, unlike "createdAt", has no database default.
    `insert into session (id, "userId", "expiresAt", token, "updatedAt")
     values ($1, $2, now() + interval '1 day', $3,
             coalesce($4::timestamptz, now()))`,
    [randomUUID(), options.userId, options.token, options.updatedAt ?? null],
  );
}

async function insertOrganization(options: {
  kind: "personal" | "team";
}): Promise<string> {
  const id = `org-${randomUUID()}`;
  await schema.database.query(
    `insert into organization (id, name, slug, "createdAt", metadata)
     values ($1, $2, $3, now(), $4)`,
    [
      id,
      `Org ${id}`,
      id,
      JSON.stringify({ sourceweft: { kind: options.kind } }),
    ],
  );
  return id;
}

async function insertMember(options: {
  organizationId: string;
  userId: string;
  role: string;
}): Promise<void> {
  await schema.database.query(
    `insert into member (id, "organizationId", "userId", role, "createdAt")
     values ($1, $2, $3, $4, now())`,
    [randomUUID(), options.organizationId, options.userId, options.role],
  );
}

async function insertBillingAccount(options: {
  teamId: string;
  userId: string;
  planFamily?: PlanFamily;
}): Promise<void> {
  await schema.database.query(
    `insert into billing_accounts (
       team_id, user_id, plan_family,
       cycle_anchor_at, cycle_start_at, cycle_end_at,
       pages_limit, monthly_credits_grant, monthly_credits_balance,
       add_on_credits_balance, credits_reserved, credits_consumed_this_cycle
     ) values ($1, $2, $3, now(), now(), now(), 0, 0, 0, 0, 0, 0)`,
    [options.teamId, options.userId, options.planFamily ?? "individual_free"],
  );
}

async function insertLedger(options: {
  id: string;
  teamId: string;
  actorUserId: string;
}): Promise<void> {
  await schema.database.query(
    `insert into usage_ledgers (
       id, team_id, actor_user_id, feature, event_type, unit_type, delta, balance_after
     ) values ($1, $2, $3, 'chat', 'consume', 'credit', -5, 95)`,
    [options.id, options.teamId, options.actorUserId],
  );
}

/** The list as the route calls it: unspecified parameters take their defaults. */
function list(input: Partial<AdminUserListQuery>) {
  return repo.listUsersForAdmin(adminUserListQuerySchema.parse(input));
}

async function emails(query: string): Promise<string[]> {
  const page = await list({ query });
  return page.items.map((item) => item.email);
}

async function ids(input: Partial<AdminUserListQuery>): Promise<string[]> {
  return (await list(input)).items.map((item) => item.id);
}

/** A search term no other test's users can match. */
const uniqueTerm = (label: string) => `${label}-${randomUUID()}`;

/** Users `<term>-0@…`, `<term>-1@…` and so on, in that order. */
async function insertUsers(term: string, count: number): Promise<string[]> {
  const inserted: string[] = [];
  for (let index = 0; index < count; index += 1) {
    inserted.push(await insertUser({ email: `${term}-${index}@example.test` }));
  }
  return inserted;
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

test("pages by number with the true total", async () => {
  const term = uniqueTerm("numbered");
  const inserted = await insertUsers(term, 25);

  const first = await list({ query: term });
  const second = await list({ query: term, page: 2 });
  assert.equal(first.items.length, 20);
  assert.equal(second.items.length, 5);
  assert.deepEqual([first.total, first.page, first.pageSize], [25, 1, 20]);
  assert.deepEqual([second.total, second.page, second.pageSize], [25, 2, 20]);
  assert.deepEqual(
    [...first.items, ...second.items].map((item) => item.id).sort(),
    [...inserted].sort(),
  );
  adminUserListResponseSchema.parse({ ...first, billingAvailable: true });
});

test("a page past the end is empty and keeps the total", async () => {
  const term = uniqueTerm("past-end");
  await insertUsers(term, 25);

  const page = await list({ query: term, page: 9 });
  assert.deepEqual(page.items, []);
  assert.equal(page.total, 25);
});

test("sorts by email and by registration, both directions", async () => {
  const term = uniqueTerm("sorted");
  // Registration order b, c, a: it differs from the email order.
  const [b, c, a] = [
    await insertUser({
      email: `${term}-b@example.test`,
      createdAt: "2026-01-01 00:00:00.000001+00",
    }),
    await insertUser({
      email: `${term}-c@example.test`,
      createdAt: "2026-01-01 00:00:00.000002+00",
    }),
    await insertUser({
      email: `${term}-a@example.test`,
      createdAt: "2026-01-01 00:00:00.000003+00",
    }),
  ];

  const query = term;
  assert.deepEqual(await ids({ query, sort: "createdAt", order: "asc" }), [
    b,
    c,
    a,
  ]);
  assert.deepEqual(await ids({ query, sort: "createdAt", order: "desc" }), [
    a,
    c,
    b,
  ]);
  assert.deepEqual(await ids({ query, sort: "email", order: "asc" }), [
    a,
    b,
    c,
  ]);
  assert.deepEqual(await ids({ query, sort: "email", order: "desc" }), [
    c,
    b,
    a,
  ]);
});

test("sorts by last activity with never-active users last", async () => {
  const term = uniqueTerm("seen");
  const [earlier, later, never] = await insertUsers(term, 3);
  await insertSession({
    userId: earlier!,
    token: randomUUID(),
    updatedAt: "2026-01-02 00:00:00+00",
  });
  // The latest of a user's sessions counts, and it is one row, not two.
  for (const updatedAt of [
    "2026-01-01 00:00:00+00",
    "2026-01-03 00:00:00+00",
  ]) {
    await insertSession({ userId: later!, token: randomUUID(), updatedAt });
  }

  const query = term;
  assert.deepEqual(await ids({ query, sort: "lastSeenAt", order: "asc" }), [
    earlier,
    later,
    never,
  ]);
  const descending = await list({ query, sort: "lastSeenAt", order: "desc" });
  assert.equal(descending.total, 3);
  assert.deepEqual(
    descending.items.map((item) => [item.id, item.lastSeenAt]),
    [
      [later, "2026-01-03T00:00:00.000Z"],
      [earlier, "2026-01-02T00:00:00.000Z"],
      [never, null],
    ],
  );
});

test("equal sort values are ordered by id, in the same direction", async () => {
  const term = uniqueTerm("tied");
  const [a, b, c, active] = ["a", "b", "c", "d"].map(
    (suffix) => `${term}-id-${suffix}`,
  );
  const createdAt = "2026-01-01 00:00:00+00";
  // Inserted out of id order, so neither direction is the order of insertion.
  for (const id of [b!, active!, c!, a!]) {
    await insertUser({ id, email: `${id}@example.test`, createdAt });
  }
  await insertSession({ userId: active!, token: randomUUID() });

  const query = term;
  assert.deepEqual(await ids({ query, sort: "createdAt", order: "asc" }), [
    a,
    b,
    c,
    active,
  ]);
  assert.deepEqual(await ids({ query, sort: "createdAt", order: "desc" }), [
    active,
    c,
    b,
    a,
  ]);
  // The never-active stay last; among themselves the id decides.
  assert.deepEqual(await ids({ query, sort: "lastSeenAt", order: "asc" }), [
    active,
    a,
    b,
    c,
  ]);
  assert.deepEqual(await ids({ query, sort: "lastSeenAt", order: "desc" }), [
    active,
    c,
    b,
    a,
  ]);
});

test("filters by status", async () => {
  const term = uniqueTerm("status");
  const [held, ...free] = await insertUsers(term, 3);
  await suspensions.suspensionRecord({
    actorUserId: "admin-1",
    targetUserId: held!,
    reason: "spam",
  });

  const suspended = await list({ query: term, status: "suspended" });
  assert.equal(suspended.total, 1);
  assert.deepEqual(
    suspended.items.map((item) => item.id),
    [held],
  );
  const active = await list({ query: term, status: "active" });
  assert.equal(active.total, 2);
  assert.deepEqual(
    active.items.map((item) => item.id).sort(),
    [...free].sort(),
  );
});

test("filters by verified email", async () => {
  const term = uniqueTerm("verified");
  await insertUsers(term, 2);
  const unverified = await insertUser({
    email: `${term}-unverified@example.test`,
    emailVerified: false,
  });

  const yes = await list({ query: term, verified: "true" });
  assert.equal(yes.total, 2);
  assert.equal(yes.items.length, 2);
  const no = await list({ query: term, verified: "false" });
  assert.equal(no.total, 1);
  assert.deepEqual(
    no.items.map((item) => item.id),
    [unverified],
  );
});

test("filters by the highest plan", async () => {
  const term = uniqueTerm("plan");
  const [paying, bare] = await insertUsers(term, 2);
  for (const planFamily of ["individual_free", "individual_pro"] as const) {
    await insertBillingAccount({
      teamId: `team-${randomUUID()}`,
      userId: paying!,
      planFamily,
    });
  }

  const pro = await list({ query: term, plan: "individual_pro" });
  assert.equal(pro.total, 1);
  assert.deepEqual(
    pro.items.map((item) => item.id),
    [paying],
  );
  // No billing account at all counts as the free plan.
  const free = await list({ query: term, plan: "individual_free" });
  assert.equal(free.total, 1);
  assert.deepEqual(
    free.items.map((item) => item.id),
    [bare],
  );
});

test("search matches email or username in part, the id exactly, and % _ literally", async () => {
  await insertUser({ email: "a_b@example.test" });
  await insertUser({ email: "axb@example.test" });
  await insertUser({ email: "100%@example.test" });

  assert.deepEqual(await emails("a_b"), ["a_b@example.test"]);
  assert.deepEqual(await emails("100%"), ["100%@example.test"]);
  assert.deepEqual(await emails("%"), ["100%@example.test"]);

  // The id matches exactly, not as a substring of some other id.
  const exactId = `exact-${randomUUID()}`;
  await insertUser({
    id: exactId,
    email: `exact-${randomUUID()}@example.test`,
  });
  const byId = await list({ query: exactId });
  assert.deepEqual(
    byId.items.map((item) => item.id),
    [exactId],
  );
});

test("an empty or blank name and username are read as none", async () => {
  // Email-link and email-code sign-ups are stored with an empty name.
  const email = `blank-${randomUUID()}@example.test`;
  const userId = await insertUser({ email, name: "" });
  await schema.database.query(`update "user" set username = $2 where id = $1`, [
    userId,
    "   ",
  ]);

  const detail = await repo.getUserForAdmin(userId, { includeBilling: false });
  assert.equal(detail?.user.name, null);
  assert.equal(detail?.user.username, null);
  const page = await list({ query: email });
  assert.equal(page.items[0]?.name, null);
  assert.equal(page.items[0]?.username, null);
});

test("detail lists every billing account, only the user's own ledger rows, and no secrets", async () => {
  const userId = await insertUser({
    email: `detail-${randomUUID()}@example.test`,
  });
  const teammateId = await insertUser({
    email: `teammate-${randomUUID()}@example.test`,
  });

  await insertAccount({
    userId,
    providerId: "credential",
    accountId: userId,
    password: "secret-hash-credential",
  });
  await insertAccount({
    userId,
    providerId: "github",
    accountId: `gh-${randomUUID()}`,
    accessToken: "secret-token-access",
    refreshToken: "secret-token-refresh",
    idToken: "secret-token-id",
  });

  await insertSession({ userId, token: `secret-session-${randomUUID()}` });

  const personalOrg = await insertOrganization({ kind: "personal" });
  const teamOrg = await insertOrganization({ kind: "team" });
  await insertMember({ organizationId: personalOrg, userId, role: "owner" });
  await insertMember({ organizationId: teamOrg, userId, role: "member" });
  await insertMember({
    organizationId: teamOrg,
    userId: teammateId,
    role: "owner",
  });

  await insertBillingAccount({ teamId: personalOrg, userId });
  await insertBillingAccount({ teamId: teamOrg, userId });

  const ownLedgerId = `ledger-own-${randomUUID()}`;
  await insertLedger({ id: ownLedgerId, teamId: teamOrg, actorUserId: userId });
  await insertLedger({
    id: `ledger-mate-${randomUUID()}`,
    teamId: teamOrg,
    actorUserId: teammateId,
  });

  const detail = await repo.getUserForAdmin(userId, { includeBilling: true });
  assert.ok(detail);
  assert.deepEqual(detail.signInMethods, ["credential", "github"]);
  assert.equal(detail.billing?.accounts.length, 2);
  assert.deepEqual(
    detail.billing?.ledger.map((row) => row.id),
    [ownLedgerId],
  );
  assert.doesNotMatch(
    JSON.stringify(detail),
    /secret-hash|secret-token|secret-session/,
  );

  // Every time field is an ISO 8601 (toISOString) string.
  assert.match(detail.user.createdAt, ISO_8601);
  assert.ok(detail.lastSeenAt);
  assert.match(detail.lastSeenAt, ISO_8601);
  for (const account of detail.billing?.accounts ?? []) {
    assert.match(account.cycleEndAt, ISO_8601);
  }
  for (const entry of detail.billing?.ledger ?? []) {
    assert.match(entry.createdAt, ISO_8601);
  }

  const teamKinds = Object.fromEntries(
    detail.teams.map((team) => [team.teamId, team.kind]),
  );
  assert.equal(teamKinds[personalOrg], "personal");
  assert.equal(teamKinds[teamOrg], "team");

  adminUserDetailResponseSchema.parse(detail);

  // The list reads the same tables, so the same secrets stay out of it.
  const page = await list({ query: userId });
  assert.equal(page.items[0]?.lastSeenAt, detail.lastSeenAt);
  assert.doesNotMatch(
    JSON.stringify(page),
    /secret-hash|secret-token|secret-session/,
  );
});

test("no account rows is fine; billing off is null; unknown id is null", async () => {
  const bareUserId = await insertUser({
    email: `bare-${randomUUID()}@example.test`,
  });
  const detail = await repo.getUserForAdmin(bareUserId, {
    includeBilling: false,
  });
  assert.ok(detail);
  assert.deepEqual(detail.signInMethods, []);
  assert.equal(detail.lastSeenAt, null);
  assert.equal(detail.billing, null);
  assert.deepEqual(detail.teams, []);
  assert.equal(
    await repo.getUserForAdmin("nobody", { includeBilling: true }),
    null,
  );
});

test("list and detail show who is suspended", async () => {
  const suspendedId = await insertUser({
    email: "held-1@example.test",
    createdAt: "2026-02-01 00:00:02+00",
  });
  const otherId = await insertUser({
    email: "held-2@example.test",
    createdAt: "2026-02-01 00:00:01+00",
  });
  await suspensions.suspensionRecord({
    actorUserId: "admin-1",
    targetUserId: suspendedId,
    reason: "spam",
  });

  const page = await list({ query: "held-" });
  assert.deepEqual(
    page.items.map((item) => item.suspended),
    [true, false],
  );

  const held = await repo.getUserForAdmin(suspendedId, {
    includeBilling: false,
  });
  assert.equal(held?.user.suspended, true);
  assert.equal(held?.suspension?.reason, "spam");
  assert.equal(held?.suspension?.suspendedBy, "admin-1");
  assert.match(held?.suspension?.createdAt ?? "", ISO_8601);
  adminUserDetailResponseSchema.parse(held);

  const other = await repo.getUserForAdmin(otherId, { includeBilling: false });
  assert.equal(other?.user.suspended, false);
  assert.equal(other?.suspension, null);
});
