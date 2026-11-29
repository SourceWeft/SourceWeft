import { beforeEach, expect, test, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({
  findSuspendedUserIds: vi.fn(),
  getUserSuspension: vi.fn(),
}));
vi.mock("../user-suspension/store", () => store);
vi.mock("@sourceweft/db", () => ({ database: { query } }));
// The real module reads the deployment config, which needs its env.
vi.mock("../market/admin", () => ({ isMarketAdmin: () => false }));

import { getUserForAdmin, listUsersForAdmin } from "./repository";

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  store.findSuspendedUserIds.mockReset().mockResolvedValue(new Set());
  store.getUserSuspension.mockReset().mockResolvedValue(null);
});

const defaults = {
  page: 1,
  pageSize: 20,
  sort: "createdAt",
  order: "desc",
} as const;

/** Answers the count with `total` and the page query with `rows`. */
function answer(rows: object[], total = rows.length) {
  query.mockImplementation(async (text: string) => ({
    rows: text.includes("count(*)") ? [{ total }] : rows,
  }));
}

/** The count query and the page query, however they were ordered. */
function listCalls() {
  const calls = query.mock.calls as [string, unknown[]][];
  return {
    count: calls.find(([text]) => text.includes("count(*)"))!,
    page: calls.find(([text]) => !text.includes("count(*)"))!,
  };
}

test("the count and the page share one filter, and input stays in parameters", async () => {
  answer([], 41);
  const result = await listUsersForAdmin({
    page: 3,
    pageSize: 50,
    sort: "email",
    order: "asc",
    query: " o'hara_% ",
    status: "active",
    verified: "false",
    plan: "team_standard",
  });
  expect(result).toEqual({ items: [], total: 41, page: 3, pageSize: 50 });

  const { count, page } = listCalls();
  const filters = ["%o'hara\\_\\%%", "o'hara_%", false, 2];
  expect(count[1]).toEqual(filters);
  expect(page[1]).toEqual([...filters, 50, 100]);
  const where = count[0].slice(count[0].indexOf("where"));
  expect(page[0]).toContain(where);
  expect(where).toContain("not exists");
  expect(page[0]).toContain("order by u.email asc nulls last, u.id asc");
  for (const text of [count[0], page[0]]) {
    expect(text).not.toContain("hara");
    expect(text).not.toContain("*, ");
    expect(text).not.toMatch(/select\s+\*/);
  }
});

test("the plan filter ranks every plan in SQL and passes only the rank", async () => {
  answer([]);
  await listUsersForAdmin({ ...defaults, plan: "enterprise_usage" });
  const { count } = listCalls();
  expect(count[1]).toEqual([4]);
  expect(count[0].match(/when '\w+' then \d+/g)).toEqual([
    "when 'individual_free' then 0",
    "when 'individual_pro' then 1",
    "when 'team_standard' then 2",
    "when 'team_premium' then 3",
    "when 'enterprise_usage' then 4",
  ]);

  // The chosen plan changes the parameter and never the text.
  query.mockClear();
  await listUsersForAdmin({ ...defaults, plan: "individual_free" });
  expect(listCalls().count[0]).toBe(count[0]);
  expect(listCalls().count[1]).toEqual([0]);
});

test.each([
  ["createdAt", "desc", 'u."createdAt" desc nulls last, u.id desc'],
  ["lastSeenAt", "asc", 'seen."lastSeenAt" asc nulls last, u.id asc'],
] as const)("sorting by %s %s", async (sort, order, clause) => {
  answer([]);
  await listUsersForAdmin({ ...defaults, sort, order });
  expect(listCalls().page[0]).toContain(`order by ${clause}`);
  expect(listCalls().count[1]).toEqual([]);
  expect(listCalls().page[1]).toEqual([20, 0]);
});

test("an empty or blank name and username are read as none", async () => {
  const row = {
    email: "link@example.test",
    emailVerified: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastSeenAt: null,
  };
  answer([
    { ...row, id: "u1", name: "", username: "  " },
    { ...row, id: "u2", name: " Ada ", username: null },
  ]);
  const page = await listUsersForAdmin(defaults);
  expect(page.items.map(({ name, username }) => ({ name, username }))).toEqual([
    { name: null, username: null },
    { name: " Ada ", username: null },
  ]);
});

test("a page asks about suspensions once, and the detail carries one", async () => {
  const row = {
    email: "ann@example.test",
    name: "Ann",
    username: null,
    emailVerified: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
  answer([
    { ...row, id: "u1", lastSeenAt: new Date("2026-01-05T00:00:00.000Z") },
    { ...row, id: "u2", lastSeenAt: null },
  ]);
  store.findSuspendedUserIds.mockResolvedValue(new Set(["u1"]));
  const page = await listUsersForAdmin(defaults);
  expect(page.items.map((item) => item.suspended)).toEqual([true, false]);
  expect(page.items.map((item) => item.lastSeenAt)).toEqual([
    "2026-01-05T00:00:00.000Z",
    null,
  ]);
  expect(store.findSuspendedUserIds.mock.calls).toEqual([[["u1", "u2"]]]);

  query.mockImplementation(async (text: string) => ({
    rows: text.includes('from "user"') ? [{ ...row, id: "u1" }] : [],
  }));
  store.getUserSuspension.mockResolvedValue({
    reason: "spam",
    suspendedBy: "admin_1",
    createdAt: new Date("2026-02-03T04:05:06.000Z"),
  });
  const detail = await getUserForAdmin("u1", { includeBilling: false });
  expect(detail?.user.suspended).toBe(true);
  expect(detail?.suspension).toEqual({
    reason: "spam",
    suspendedBy: "admin_1",
    createdAt: "2026-02-03T04:05:06.000Z",
  });
});
