import { listBlogAdminPostsQuerySchema } from "@sourceweft/contracts";
import { expect, test } from "vitest";

import {
  blogViewSearch,
  changeBlogView,
  DEFAULT_BLOG_VIEW,
  parseBlogView,
} from "./admin-blog-query";

const parse = (search: string) => parseBlogView(new URLSearchParams(search));

const full = {
  page: 3,
  pageSize: 50,
  query: "a&b =c",
  status: "hidden",
} as const;

test("the default view is the contract's default query", () => {
  expect(DEFAULT_BLOG_VIEW).toEqual({
    ...listBlogAdminPostsQuerySchema.parse({}),
    query: "",
  });
  expect(parse("")).toEqual(DEFAULT_BLOG_VIEW);
  expect(blogViewSearch(DEFAULT_BLOG_VIEW)).toBe("");
});

test("a view with every field set survives a round trip", () => {
  expect(blogViewSearch(full)).toBe(
    "q=a%26b+%3Dc&page=3&size=50&status=hidden",
  );
  expect(parse(blogViewSearch(full))).toEqual(full);
});

test("a bad value becomes the default for that field only", () => {
  expect(parse("page=0&size=7&status=all&q=mcp")).toEqual({
    ...DEFAULT_BLOG_VIEW,
    query: "mcp",
  });
  expect(parse(`page=2&status=draft&q=${"a".repeat(201)}`)).toEqual({
    ...DEFAULT_BLOG_VIEW,
    page: 2,
    status: "draft",
  });
  expect(parse("page=100001&size=100")).toEqual({
    ...DEFAULT_BLOG_VIEW,
    pageSize: 100,
  });
});

test("the query is trimmed, and omitted when blank", () => {
  expect(parse("q=%20mcp%20").query).toBe("mcp");
  expect(blogViewSearch({ ...DEFAULT_BLOG_VIEW, query: "  " })).toBe("");
});

test("changing anything but the page returns to page 1", () => {
  expect(changeBlogView(full, { status: "draft" }).page).toBe(1);
  expect(changeBlogView(full, { status: undefined }).page).toBe(1);
  expect(changeBlogView(full, { query: "x" }).page).toBe(1);
  expect(changeBlogView(full, { pageSize: 20 }).page).toBe(1);
  expect(changeBlogView(full, { page: 4 })).toEqual({ ...full, page: 4 });
});
