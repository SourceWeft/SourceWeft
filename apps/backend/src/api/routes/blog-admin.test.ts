import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { createRouteTestApp, readJson } from "../../test/hono";

// The admin's blog routes: who may call them, what an import writes and
// refuses, and what publishing does.
const mocks = vi.hoisted(() => ({
  admin: true,
  signedIn: true,
  listBlogArticlesForAdmin: vi.fn(),
  getBlogArticleForAdmin: vi.fn(),
  getBlogPostForAdmin: vi.fn(),
  setBlogPostStatus: vi.fn(),
  getBlogPostStates: vi.fn(),
  upsertBlogPost: vi.fn(),
  upsertBlogAsset: vi.fn(),
  pruneBlogAssets: vi.fn(),
  putPublicObject: vi.fn(),
  storage: true,
}));

vi.mock("../middleware/auth-session", async () =>
  (await import("../../test/hono")).signedInWhen("admin_1", mocks),
);
vi.mock("../../modules/market/admin", () => ({
  isMarketAdmin: () => mocks.admin,
}));
vi.mock("../../shared/public-storage", () => ({
  isPublicStorageConfigured: () => mocks.storage,
  publicObjectUrl: (key: string) => `https://assets.example/${key}`,
  putPublicObject: mocks.putPublicObject,
}));
vi.mock("../../modules/blog/repository", () => ({
  BLOG_SOURCE_MARKDOWN: "markdown",
  buildBlogAssetId: (input: { postId: string }) => `asset_${input.postId}`,
  pruneBlogAssets: mocks.pruneBlogAssets,
  upsertBlogAsset: mocks.upsertBlogAsset,
  buildBlogPostId: (articleId: string, locale: string) =>
    `post_${articleId}_${locale}`,
  getBlogPostForAdmin: mocks.getBlogPostForAdmin,
  getBlogPostStates: mocks.getBlogPostStates,
  getBlogArticleForAdmin: mocks.getBlogArticleForAdmin,
  listBlogArticlesForAdmin: mocks.listBlogArticlesForAdmin,
  setBlogPostStatus: mocks.setBlogPostStatus,
  upsertBlogPost: mocks.upsertBlogPost,
}));

import { registerBlogAdminRoutes } from "./blog-admin";

const createTestApp = () => createRouteTestApp(registerBlogAdminRoutes);
const base = "/v1/blog/admin";
const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const row = {
  id: "post_what-is-mcp_en",
  articleId: "what-is-mcp",
  locale: "en",
  slug: "what-is-mcp",
  status: "draft",
  syncEnabled: true,
  title: "What is MCP?",
  excerpt: "An open protocol.",
  category: "Guides",
  tags: ["MCP"],
  readingTimeMinutes: 5,
  publishedAt: null,
  syncedAt: new Date("2026-11-15T01:00:00.000Z"),
  source: "markdown",
};

const article = (fields: string, bodyText = "## Hello\n\nBody.") =>
  `---\n${fields}\n---\n\n${bodyText}\n`;
const english = {
  path: "01/en.md",
  content: article(
    "articleId: what-is-mcp\nlocale: en\nslug: what-is-mcp\ntitle: What is MCP?\nexcerpt: An open protocol.\nstatus: draft",
  ),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admin = true;
  mocks.signedIn = true;
  mocks.listBlogArticlesForAdmin.mockResolvedValue({
    items: [{ articleId: row.articleId, versions: [row] }],
    total: 1,
  });
  mocks.getBlogArticleForAdmin.mockResolvedValue({
    articleId: row.articleId,
    versions: [row],
  });
  mocks.getBlogPostForAdmin.mockResolvedValue({
    ...row,
    contentHtml: "<p>Body.</p>",
  });
  mocks.setBlogPostStatus.mockResolvedValue({
    ...row,
    status: "published",
    publishedAt: new Date("2026-11-16T00:00:00.000Z"),
    contentHtml: "<p>Body.</p>",
  });
  mocks.getBlogPostStates.mockResolvedValue(new Map());
  mocks.storage = true;
  mocks.putPublicObject.mockImplementation(async (input: { key: string }) => ({
    bucket: "public",
    key: input.key,
    publicUrl: `https://assets.example/${input.key}`,
  }));
});

test("every route is 401 signed out and 403 for a non-admin", async () => {
  const requests: Array<[string, RequestInit?]> = [
    [`${base}/posts`],
    [`${base}/posts/post_1`],
    [`${base}/articles/what-is-mcp`],
    [`${base}/posts/post_1/status`, json({ status: "published" })],
    [`${base}/import`, json({ files: [english] })],
  ];

  mocks.signedIn = false;
  for (const [path, init] of requests) {
    assert.equal((await createTestApp().request(path, init)).status, 401, path);
  }
  mocks.signedIn = true;
  mocks.admin = false;
  for (const [path, init] of requests) {
    assert.equal((await createTestApp().request(path, init)).status, 403, path);
  }
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
  assert.equal(mocks.setBlogPostStatus.mock.calls.length, 0);
  assert.equal(mocks.listBlogArticlesForAdmin.mock.calls.length, 0);
  assert.equal(mocks.getBlogArticleForAdmin.mock.calls.length, 0);
});

const isoRow = { ...row, syncedAt: "2026-11-15T01:00:00.000Z" };

test("lists a page of articles with their versions' dates as ISO strings", async () => {
  const response = await createTestApp().request(`${base}/posts`);
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), {
    items: [{ articleId: row.articleId, versions: [isoRow] }],
    total: 1,
    page: 1,
    pageSize: 20,
  });
  assert.deepEqual(mocks.listBlogArticlesForAdmin.mock.calls[0]?.[0], {
    page: 1,
    pageSize: 20,
  });
});

test("passes the page, search and status on to the list", async () => {
  const response = await createTestApp().request(
    `${base}/posts?page=3&pageSize=50&q=mcp&status=hidden`,
  );
  assert.equal(response.status, 200);
  const body = await readJson(response);
  assert.equal(body.page, 3);
  assert.equal(body.pageSize, 50);
  assert.deepEqual(mocks.listBlogArticlesForAdmin.mock.calls[0]?.[0], {
    page: 3,
    pageSize: 50,
    q: "mcp",
    status: "hidden",
  });
});

test("a bad page, page size or status is 400", async () => {
  for (const query of ["pageSize=30", "page=0", "status=nope"]) {
    const response = await createTestApp().request(`${base}/posts?${query}`);
    assert.equal(response.status, 400, query);
  }
  assert.equal(mocks.listBlogArticlesForAdmin.mock.calls.length, 0);
});

test("reads one article with its versions; an article with no post is 404", async () => {
  const found = await createTestApp().request(
    `${base}/articles/${row.articleId}`,
  );
  assert.equal(found.status, 200);
  assert.deepEqual(await readJson(found), {
    articleId: row.articleId,
    versions: [isoRow],
  });
  assert.equal(mocks.getBlogArticleForAdmin.mock.calls[0]?.[0], row.articleId);

  mocks.getBlogArticleForAdmin.mockResolvedValueOnce(null);
  assert.equal(
    (await createTestApp().request(`${base}/articles/missing`)).status,
    404,
  );
});

test("reads one post with its rendered body; an unknown id is 404", async () => {
  const found = await createTestApp().request(`${base}/posts/${row.id}`);
  assert.equal(found.status, 200);
  assert.equal((await readJson(found)).contentHtml, "<p>Body.</p>");

  mocks.getBlogPostForAdmin.mockResolvedValueOnce(null);
  assert.equal(
    (await createTestApp().request(`${base}/posts/missing`)).status,
    404,
  );
});

test("sets a status; a bad status is 400 and an unknown post is 404", async () => {
  const published = await createTestApp().request(
    `${base}/posts/${row.id}/status`,
    json({ status: "published" }),
  );
  assert.equal(published.status, 200);
  assert.deepEqual(mocks.setBlogPostStatus.mock.calls[0]?.[0], {
    id: row.id,
    status: "published",
  });
  const body = await readJson(published);
  assert.equal(body.status, "published");
  assert.equal(body.publishedAt, "2026-11-16T00:00:00.000Z");

  const bad = await createTestApp().request(
    `${base}/posts/${row.id}/status`,
    json({ status: "live" }),
  );
  assert.equal(bad.status, 400);

  mocks.setBlogPostStatus.mockResolvedValueOnce(null);
  const missing = await createTestApp().request(
    `${base}/posts/missing/status`,
    json({ status: "draft" }),
  );
  assert.equal(missing.status, 404);
});

test("an import writes new posts with their file's status", async () => {
  const response = await createTestApp().request(
    `${base}/import`,
    json({ files: [english] }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), {
    dryRun: false,
    posts: [
      {
        path: "01/en.md",
        articleId: "what-is-mcp",
        locale: "en",
        slug: "what-is-mcp",
        title: "What is MCP?",
        created: true,
      },
    ],
  });
  const written = mocks.upsertBlogPost.mock.calls[0]?.[0];
  assert.equal(written.id, "post_what-is-mcp_en");
  assert.equal(written.status, "draft");
  assert.equal(written.contentHtml, '<h2 id="hello">Hello</h2>\n<p>Body.</p>');
  assert.equal(written.metadataJson.source, "markdown");
});

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const illustrated = {
  path: "01/en.md",
  content: article(
    "articleId: what-is-mcp\nlocale: en\nslug: what-is-mcp\ntitle: What is MCP?\nexcerpt: An open protocol.\nstatus: draft",
    "![The diagram](diagram.png)",
  ),
};
const diagram = {
  path: "01/diagram.png",
  contentBase64: png.toString("base64"),
};

test("an import stores the images its articles show", async () => {
  const response = await createTestApp().request(
    `${base}/import`,
    json({ files: [illustrated], images: [diagram] }),
  );
  assert.equal(response.status, 200);
  const stored = mocks.putPublicObject.mock.calls[0]?.[0];
  assert.deepEqual([...stored.body], [...png]);
  assert.equal(
    mocks.upsertBlogPost.mock.calls[0]?.[0].contentHtml,
    `<figure><img src="https://assets.example/${stored.key}" alt="The diagram"></figure>`,
  );
  assert.equal(
    mocks.upsertBlogAsset.mock.calls[0]?.[0].postId,
    "post_what-is-mcp_en",
  );
});

test("a dry run with images stores nothing, and a missing image is a per-file problem", async () => {
  const dry = await createTestApp().request(
    `${base}/import`,
    json({ files: [illustrated], images: [diagram], dryRun: true }),
  );
  assert.equal(dry.status, 200);
  assert.equal(mocks.putPublicObject.mock.calls.length, 0);

  const missing = await createTestApp().request(
    `${base}/import`,
    json({ files: [illustrated] }),
  );
  assert.equal(missing.status, 400);
  assert.match(
    JSON.stringify(await readJson(missing)),
    /Image file is not in this import: 01\/diagram\.png/,
  );
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
});

test("images are refused on a deployment without the public bucket", async () => {
  mocks.storage = false;
  const response = await createTestApp().request(
    `${base}/import`,
    json({ files: [illustrated], images: [diagram] }),
  );
  assert.equal(response.status, 400);
  assert.match(
    JSON.stringify(await readJson(response)),
    /Images need the public asset bucket/,
  );
  assert.equal(mocks.putPublicObject.mock.calls.length, 0);
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
});

test("an import keeps an existing post's status and publish date", async () => {
  const publishedAt = new Date("2026-11-16T00:00:00.000Z");
  mocks.getBlogPostStates.mockResolvedValue(
    new Map([["post_what-is-mcp_en", { status: "published", publishedAt }]]),
  );

  const response = await createTestApp().request(
    `${base}/import`,
    // The uploaded file still says draft; the live article must stay live.
    json({ files: [english] }),
  );
  assert.equal(response.status, 200);
  const body = await readJson(response);
  assert.equal((body.posts as Array<{ created: boolean }>)[0]?.created, false);
  const written = mocks.upsertBlogPost.mock.calls[0]?.[0];
  assert.equal(written.status, "published");
  assert.equal(written.publishedAt, publishedAt);
});

test("a dry run validates and writes nothing", async () => {
  const response = await createTestApp().request(
    `${base}/import`,
    json({ files: [english], dryRun: true }),
  );
  assert.equal(response.status, 200);
  assert.equal((await readJson(response)).dryRun, true);
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
  assert.equal(mocks.getBlogPostStates.mock.calls.length, 0);
});

test("one invalid file fails the whole import with per-file problems", async () => {
  const response = await createTestApp().request(
    `${base}/import`,
    json({
      files: [
        english,
        { path: "bad.md", content: article("locale: en\nslug: x\ntitle: X") },
      ],
    }),
  );
  assert.equal(response.status, 400);
  const body = await readJson(response);
  assert.equal(body.code, "VALIDATION_ERROR");
  const problems = (
    body.details as { problems: Array<{ path: string; message: string }> }
  ).problems;
  assert.equal(problems.length, 1);
  assert.equal(problems[0]?.path, "bad.md");
  assert.match(problems[0]?.message ?? "", /articleId is required/);
  assert.match(problems[0]?.message ?? "", /excerpt is required/);
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
});

test("duplicate article+locale across uploaded files is refused", async () => {
  const response = await createTestApp().request(
    `${base}/import`,
    json({ files: [english, { ...english, path: "copy/en.md" }] }),
  );
  assert.equal(response.status, 400);
  const body = await readJson(response);
  const problems = (body.details as { problems: Array<{ message: string }> })
    .problems;
  assert.match(problems[0]?.message ?? "", /Duplicate articleId \+ locale/);
  assert.equal(mocks.upsertBlogPost.mock.calls.length, 0);
});

test("an empty or malformed request body is 400", async () => {
  assert.equal(
    (await createTestApp().request(`${base}/import`, json({ files: [] })))
      .status,
    400,
  );
  const notJson = await createTestApp().request(`${base}/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  assert.equal(notJson.status, 400);
});
