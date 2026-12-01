// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  listBlogAdminPosts: vi.fn(),
  getBlogAdminArticle: vi.fn(),
  getBlogAdminPost: vi.fn(),
  setBlogAdminPostStatus: vi.fn(),
}));
vi.mock("../../../../../lib/blog-admin", async (original) => ({
  ...(await original<typeof import("../../../../../lib/blog-admin")>()),
  ...api,
}));

import { BlogArticle } from "./blog-article";
import { blogArticles, blogPost } from "./blog-posts.fixture";
import { button, flush, mountWithIntl, unmountAll } from "@/test/react";

let container: HTMLDivElement;
afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

const body = '<h2 id="hello">Hello</h2><p>Body.</p>';
const mcp = blogArticles[1]!;

async function render(props: { articleId?: string; initialLocale?: string } = {}) {
  ({ container } = await mountWithIntl(
    <BlogArticle articleId={props.articleId ?? "what-is-mcp"} initialLocale={props.initialLocale} />,
  ));
  await flush(3);
}

async function click(label: string) {
  await act(async () => {
    button(label)!.click();
  });
  await flush(2);
}

test("opens on the first language version and previews it", async () => {
  api.getBlogAdminArticle.mockResolvedValue(mcp);
  api.getBlogAdminPost.mockResolvedValue({ ...blogPost(), contentHtml: body });
  await render();

  expect(api.getBlogAdminArticle).toHaveBeenCalledTimes(1);
  expect(api.getBlogAdminArticle).toHaveBeenCalledWith("what-is-mcp");
  expect(api.listBlogAdminPosts).not.toHaveBeenCalled();
  expect(api.getBlogAdminPost).toHaveBeenCalledWith("post_mcp_en");
  expect(container.querySelector("h1")?.textContent).toBe("What is MCP?");
  expect(container.querySelector(".blog-content h2")?.textContent).toBe("Hello");
  expect(container.textContent).toContain("/blog/what-is-mcp");
  expect(container.querySelector('a[href="/dashboard/admin/blog"]')?.textContent).toContain(
    "All articles",
  );
  expect(button("Unpublish")).toBeUndefined();
});

test("opens on the language in the address, and switching language keeps the address in step", async () => {
  api.getBlogAdminArticle.mockResolvedValue(mcp);
  api.getBlogAdminPost.mockResolvedValue({ ...blogPost(), contentHtml: body });
  await render({ initialLocale: "zh-CN" });
  expect(api.getBlogAdminPost).toHaveBeenCalledWith("post_mcp_cn");
  expect(container.querySelector("h1")?.textContent).toBe("什么是 MCP？");
  expect(button("Unpublish")).toBeDefined();

  await click("zh-TW · Draft");
  expect(api.getBlogAdminPost).toHaveBeenLastCalledWith("post_mcp_tw");
  expect(window.location.pathname + window.location.search).toBe(
    "/dashboard/admin/blog/what-is-mcp?locale=zh-TW",
  );
});

test("publishing updates the status and offers the public page", async () => {
  api.getBlogAdminArticle.mockResolvedValue(mcp);
  api.getBlogAdminPost.mockResolvedValue({ ...blogPost(), contentHtml: body });
  api.setBlogAdminPostStatus.mockResolvedValue({
    ...blogPost({ status: "published", publishedAt: "2026-11-17T00:00:00.000Z" }),
    contentHtml: body,
  });
  await render();

  await click("Publish");
  expect(api.setBlogAdminPostStatus).toHaveBeenCalledWith("post_mcp_en", "published");
  expect(button("en · Published")).toBeDefined();
  expect(button("Unpublish")).toBeDefined();
  expect(container.textContent).toContain("View on site");
  // The version is updated in place, without reading the article again.
  expect(api.getBlogAdminArticle).toHaveBeenCalledTimes(1);
  expect(button("zh-TW · Draft")).toBeDefined();
});

test("a status change that fails keeps the article as it was and says so", async () => {
  api.getBlogAdminArticle.mockResolvedValue(mcp);
  api.getBlogAdminPost.mockResolvedValue({ ...blogPost(), contentHtml: body });
  api.setBlogAdminPostStatus.mockRejectedValue(new Error("Forbidden"));
  await render();
  await click("Publish");
  expect(container.textContent).toContain("Forbidden");
  expect(button("en · Draft")).toBeDefined();
});

test("an unknown article says so", async () => {
  api.getBlogAdminArticle.mockRejectedValue(
    Object.assign(new Error("Article not found"), { status: 404 }),
  );
  await render({ articleId: "missing" });
  expect(container.textContent).toContain("There is no article with the ID missing.");
  expect(container.textContent).not.toContain("Article not found");
  expect(api.getBlogAdminPost).not.toHaveBeenCalled();
});

test("any other failure says what went wrong", async () => {
  api.getBlogAdminArticle.mockRejectedValue(
    Object.assign(new Error("offline"), { status: 500 }),
  );
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("offline");
  expect(container.textContent).not.toContain("There is no article");
});
