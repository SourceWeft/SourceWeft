import { adminUserListQuerySchema } from "@sourceweft/contracts";
import { expect, test } from "vitest";

import {
  changeUsersView,
  DEFAULT_USERS_VIEW,
  parseUsersView,
  usersViewSearch,
} from "./admin-users-query";

const parse = (search: string) => parseUsersView(new URLSearchParams(search));

const view = {
  ...DEFAULT_USERS_VIEW,
  query: "ann",
  page: 3,
  pageSize: 50,
  status: "suspended",
} as const;

test("the default view is the contract's default query", () => {
  expect(DEFAULT_USERS_VIEW).toEqual({
    ...adminUserListQuerySchema.parse({}),
    query: "",
  });
  expect(parse("")).toEqual(DEFAULT_USERS_VIEW);
  expect(usersViewSearch(DEFAULT_USERS_VIEW)).toBe("");
});

test("anything unknown or out of range becomes the default", () => {
  for (const search of [
    "page=-1&size=7&sort=password&order=up&status=x&verified=maybe&plan=gold",
    "page=0&size=1000&sort=&order=&status=&verified=&plan=&q=",
    "page=1.5&size=abc&q=%20%20",
    "page=100001&size=Infinity",
    `page=NaN&q=${"a".repeat(201)}`,
    "pageSize=50&query=ann&unknown=1",
  ]) {
    expect(parse(search), search).toEqual(DEFAULT_USERS_VIEW);
  }
});

test("a bad value does not discard the good ones", () => {
  expect(parse("page=2&size=7&sort=email&order=up")).toEqual({
    ...DEFAULT_USERS_VIEW,
    page: 2,
    sort: "email",
  });
});

test("a view survives a round trip through the address", () => {
  expect(usersViewSearch(view)).toBe("q=ann&page=3&size=50&status=suspended");
  expect(parse(usersViewSearch(view))).toEqual(view);

  const full = {
    page: 2,
    pageSize: 100,
    sort: "lastSeenAt",
    order: "asc",
    query: "a&b =c",
    status: "active",
    verified: "false",
    plan: "team_standard",
  } as const;
  expect(parse(usersViewSearch(full))).toEqual(full);
});

test("the query is trimmed, and omitted when blank", () => {
  expect(parse("q=%20ann%20").query).toBe("ann");
  expect(usersViewSearch({ ...DEFAULT_USERS_VIEW, query: " ann " })).toBe(
    "q=ann",
  );
  expect(usersViewSearch({ ...DEFAULT_USERS_VIEW, query: "  " })).toBe("");
});

test("any change other than the page returns to page 1", () => {
  expect(changeUsersView(view, { sort: "email" })).toEqual({
    ...view,
    sort: "email",
    page: 1,
  });
  expect(changeUsersView(view, { status: undefined }).page).toBe(1);
  expect(changeUsersView(view, { pageSize: 100, page: 4 }).page).toBe(1);
  expect(changeUsersView(view, { page: 4 })).toEqual({ ...view, page: 4 });
});

test("a change that changes nothing keeps the page", () => {
  for (const change of [
    { query: "ann" },
    { status: "suspended" },
    { verified: undefined },
    { pageSize: 50 },
  ] as const) {
    expect(changeUsersView(view, change).page, JSON.stringify(change)).toBe(3);
  }
});
