import { beforeEach, expect, test, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("@sourceweft/db", () => ({ database: { query } }));
// The real module reads the deployment config, which needs its env.
vi.mock("../market/admin", () => ({ isMarketAdmin: () => false }));

import { InvalidAdminUserCursorError, listUsersForAdmin } from "./repository";

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
});

const cursorFor = (createdAt: string) =>
  Buffer.from(JSON.stringify([createdAt, "u1"]), "utf8").toString("base64url");

test.each([
  "2026-01-01 00:00:00.000001+00",
  "2026-01-01 00:00:00+00",
  "2026-12-31 23:59:59.5-08",
  "2028-02-29 05:30:00.123456+05:30",
])("a cursor holding %s reaches the query untouched", async (createdAt) => {
  await listUsersForAdmin({ cursor: cursorFor(createdAt) });
  expect(query.mock.calls[0]![1]).toEqual([createdAt, "u1", 51]);
});

test.each([
  "1",
  "2026",
  "2026-01-01",
  "2026-01-01T00:00:00.000Z",
  "Thu, 01 Jan 2026 00:00:00 GMT",
  "2026-01-01 00:00:00",
  "2026-02-30 00:00:00+00",
  "2026-13-01 00:00:00+00",
  "2026-01-01 24:00:01+00",
  "2026-01-01 00:60:00+00",
  "2026-01-01 00:00:00+99",
  "2026-01-01 00:00:00.0000001+00",
  "0000-01-01 00:00:00+00",
  "2026-01-01 00:00:00+00 junk",
])("a cursor holding %s is refused before any query", async (createdAt) => {
  await expect(
    listUsersForAdmin({ cursor: cursorFor(createdAt) }),
  ).rejects.toBeInstanceOf(InvalidAdminUserCursorError);
  expect(query).not.toHaveBeenCalled();
});

test("an empty or blank name and username are read as none", async () => {
  const row = {
    email: "link@example.test",
    emailVerified: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    createdAtText: "2026-01-01 00:00:00+00",
  };
  query.mockResolvedValue({
    rows: [
      { ...row, id: "u1", name: "", username: "  " },
      { ...row, id: "u2", name: " Ada ", username: null },
    ],
  });
  const page = await listUsersForAdmin({});
  expect(
    page.items.map(({ name, username }) => ({ name, username })),
  ).toEqual([
    { name: null, username: null },
    { name: " Ada ", username: null },
  ]);
});
