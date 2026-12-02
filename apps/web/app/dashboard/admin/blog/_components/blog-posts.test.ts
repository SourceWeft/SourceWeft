import { expect, test } from "vitest";

import {
  blogArticleAdminHref,
  blogPostPublicPath,
  visibilityOf,
} from "./blog-posts";

test("visibility and public address", () => {
  expect(visibilityOf({ status: "published", syncEnabled: true })).toBe("published");
  expect(visibilityOf({ status: "published", syncEnabled: false })).toBe("hidden");
  expect(visibilityOf({ status: "draft", syncEnabled: true })).toBe("draft");
  expect(blogPostPublicPath({ locale: "en", slug: "what-is-mcp" })).toBe("/blog/what-is-mcp");
  expect(blogPostPublicPath({ locale: "zh-TW", slug: "what-is-mcp-zh-tw" })).toBe(
    "/zh-TW/blog/what-is-mcp-zh-tw",
  );
});

test("an article's admin address, with or without a language", () => {
  expect(blogArticleAdminHref("what-is-mcp")).toBe("/dashboard/admin/blog/what-is-mcp");
  expect(blogArticleAdminHref("what-is-mcp", "zh-CN")).toBe(
    "/dashboard/admin/blog/what-is-mcp?locale=zh-CN",
  );
});
