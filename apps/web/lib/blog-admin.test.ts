import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { DEFAULT_BLOG_VIEW } from "./admin-blog-query";
import { getBlogAdminArticle, listBlogAdminPosts } from "./blog-admin";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const asked = () => new URL(String(fetchMock.mock.lastCall?.[0]));

test("the list is asked for a page, with the search and status when set", async () => {
  await listBlogAdminPosts(DEFAULT_BLOG_VIEW);
  expect(asked().pathname).toBe("/v1/blog/admin/posts");
  expect(asked().search).toBe("?page=1&pageSize=20");

  await listBlogAdminPosts({
    page: 2,
    pageSize: 50,
    query: " a&b ",
    status: "draft",
  });
  expect(Object.fromEntries(asked().searchParams)).toEqual({
    page: "2",
    pageSize: "50",
    q: "a&b",
    status: "draft",
  });
});

test("an article id is encoded into the path", async () => {
  await getBlogAdminArticle("a b/c");
  expect(asked().pathname).toBe("/v1/blog/admin/articles/a%20b%2Fc");
});
