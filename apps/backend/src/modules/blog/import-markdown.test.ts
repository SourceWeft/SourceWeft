import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  upsertAsset: vi.fn(),
  prune: vi.fn(),
  put: vi.fn(),
  storage: true,
}));
vi.mock("../../shared/public-storage", () => ({
  isPublicStorageConfigured: () => mocks.storage,
  publicObjectUrl: (key: string) => `https://assets.example/${key}`,
  putPublicObject: mocks.put,
}));
vi.mock("./repository", () => ({
  BLOG_SOURCE_MARKDOWN: "markdown",
  buildBlogAssetId: (input: { postId: string; sha256: string }) =>
    `asset_${input.postId}_${input.sha256.slice(0, 8)}`,
  pruneBlogAssets: mocks.prune,
  upsertBlogAsset: mocks.upsertAsset,
  buildBlogPostId: (articleId: string, locale: string) =>
    `post_${articleId}_${locale}`,
  getBlogPostStates: async () => new Map(),
  upsertBlogPost: mocks.upsert,
}));

import { importMarkdownBlog, prepareMarkdownPosts } from "./import-markdown";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);
const illustrated = (body: string) =>
  article(
    "articleId: tasks\nlocale: en\nslug: tasks\ntitle: Tasks\nexcerpt: Tasks.",
    body,
  );

let dir = "";

const article = (
  fields: string,
  body = "## Hello\n\nA [link](https://sourceweft.com/mcp).",
) => `---\n${fields}\n---\n\n${body}\n`;

beforeEach(async () => {
  mocks.upsert.mockReset();
  mocks.upsertAsset.mockReset();
  mocks.prune.mockReset();
  mocks.put.mockReset();
  mocks.put.mockImplementation(async (input: { key: string }) => ({
    bucket: "public",
    key: input.key,
    publicUrl: `https://assets.example/${input.key}`,
  }));
  mocks.storage = true;
  dir = await mkdtemp(join(tmpdir(), "blog-import-"));
  await mkdir(join(dir, "01-what-is-mcp"), { recursive: true });
  await writeFile(
    join(dir, "01-what-is-mcp", "en.md"),
    article(
      "articleId: what-is-mcp\nlocale: en\nslug: what-is-mcp\ntitle: What is MCP?\nexcerpt: An open protocol.\nstatus: published\npublishedAt: 2026-11-15\ntags: [MCP]",
    ),
  );
  await writeFile(
    join(dir, "01-what-is-mcp", "zh-CN.md"),
    article(
      "articleId: what-is-mcp\nlocale: zh-CN\nslug: what-is-mcp-zh-cn\ntitle: 什么是 MCP？\nexcerpt: 一个开放协议。",
    ),
  );
  await writeFile(join(dir, "notes.txt"), "not an article");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("writes one row per file, marked as Markdown-sourced", async () => {
  const result = await importMarkdownBlog({ dir });

  assert.deepEqual(
    {
      scanned: result.scanned,
      upserted: result.upserted,
      published: result.published,
    },
    { scanned: 2, upserted: 2, published: 1 },
  );
  assert.equal(mocks.upsert.mock.calls.length, 2);
  const english = mocks.upsert.mock.calls[0]?.[0];
  assert.equal(english.id, "post_what-is-mcp_en");
  assert.equal(english.slug, "what-is-mcp");
  assert.equal(english.status, "published");
  assert.equal(english.syncEnabled, true);
  assert.equal(
    english.contentHtml,
    '<h2 id="hello">Hello</h2>\n<p>A <a href="https://sourceweft.com/mcp">link</a>.</p>',
  );
  assert.equal(english.metadataJson.source, "markdown");
  assert.equal(english.ogImageAssetId, null);
  const chinese = mocks.upsert.mock.calls[1]?.[0];
  assert.equal(chinese.status, "draft");
  assert.equal(chinese.locale, "zh-CN");
});

test("--dry-run and --validate-only write nothing", async () => {
  const dry = await importMarkdownBlog({ dir, dryRun: true });
  assert.equal(dry.upserted, 2);
  const validated = await importMarkdownBlog({ dir, validateOnly: true });
  assert.equal(validated.upserted, 0);
  assert.equal(validated.validated, 2);
  assert.equal(mocks.upsert.mock.calls.length, 0);
});

test("one bad file fails the run before anything is written", async () => {
  await writeFile(
    join(dir, "bad.md"),
    article(
      "articleId: x\nlocale: en\nslug: x\ntitle: X\nexcerpt: X",
      "![img](missing.png)",
    ),
  );
  await assert.rejects(
    importMarkdownBlog({ dir }),
    /bad\.md: Image file is not in this import: missing\.png/,
  );
  assert.equal(mocks.upsert.mock.calls.length, 0);
});

test("an article's images are stored first, then listed as its assets", async () => {
  await mkdir(join(dir, "02-tasks", "shots"), { recursive: true });
  await writeFile(
    join(dir, "02-tasks", "en.md"),
    illustrated(
      "![The list](shots/list.png)\n\n![The list again](shots/list.png)",
    ),
  );
  await writeFile(join(dir, "02-tasks", "shots", "list.png"), PNG);
  const order: string[] = [];
  mocks.put.mockImplementation(async (input: { key: string }) => {
    order.push("put");
    return { bucket: "public", key: input.key, publicUrl: "" };
  });
  mocks.upsert.mockImplementation(async () => void order.push("post"));

  await importMarkdownBlog({ dir });

  // One object for one file, however often the article shows it.
  assert.equal(mocks.put.mock.calls.length, 1);
  const stored = mocks.put.mock.calls[0]?.[0];
  assert.match(stored.key, /^blog\/tasks\/en\/[0-9a-f]{64}-list\.png$/);
  assert.equal(stored.contentType, "image/png");
  assert.equal(order[0], "put");

  const post = mocks.upsert.mock.calls.find(
    ([row]) => row.articleId === "tasks",
  )?.[0];
  const figure = `<figure><img src="https://assets.example/${stored.key}" alt="The list"></figure>`;
  assert.equal(post.contentHtml.split("\n")[0], figure);

  const asset = mocks.upsertAsset.mock.calls[0]?.[0];
  assert.equal(mocks.upsertAsset.mock.calls.length, 1);
  assert.equal(asset.postId, "post_tasks_en");
  assert.equal(asset.assetKind, "content_image");
  assert.equal(asset.asset.storageBucket, "public");
  assert.equal(asset.asset.sizeBytes, PNG.byteLength);
  assert.deepEqual(
    mocks.prune.mock.calls.find(
      ([input]) => input.postId === "post_tasks_en",
    )?.[0],
    { postId: "post_tasks_en", keepAssetIds: [asset.id] },
  );
  // An article without images drops any asset it listed before.
  assert.deepEqual(
    mocks.prune.mock.calls.find(
      ([input]) => input.postId === "post_what-is-mcp_en",
    )?.[0],
    { postId: "post_what-is-mcp_en", keepAssetIds: [] },
  );
});

test("validating an article with images needs no bucket and stores nothing", async () => {
  mocks.storage = false;
  await writeFile(join(dir, "tasks.md"), illustrated("![The list](list.png)"));
  await writeFile(join(dir, "list.png"), PNG);

  const validated = await importMarkdownBlog({ dir, validateOnly: true });
  assert.equal(validated.validated, 3);
  assert.equal(mocks.put.mock.calls.length, 0);

  await assert.rejects(
    importMarkdownBlog({ dir }),
    /tasks\.md: Images need the public asset bucket/,
  );
  assert.equal(mocks.put.mock.calls.length, 0);
  assert.equal(mocks.upsert.mock.calls.length, 0);
});

test("an image that is not a picture, too large, outside the import or unused is refused", () => {
  const publicUrl = (key: string) => `https://assets.example/${key}`;
  const prepare = (body: string, bytes: Uint8Array, path = "a/list.png") =>
    prepareMarkdownPosts([{ path: "a/en.md", content: illustrated(body) }], {
      images: [{ path, bytes }],
      publicUrl,
    });

  assert.throws(
    () =>
      prepare("![The list](list.png)", Buffer.from("<svg onload=alert(1)>")),
    /Image must be a PNG, JPEG, WebP or GIF file: a\/list\.png/,
  );
  assert.throws(
    () =>
      prepare(
        "![The list](list.png)",
        Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]),
      ),
    /Image is larger than 4 MB/,
  );
  assert.throws(
    () => prepare("![The list](https://example.com/list.png)", PNG),
    /must be a file imported with the article/,
  );
  assert.throws(
    () => prepare("![The list](../../list.png)", PNG),
    /leaves the imported folder/,
  );
  assert.throws(
    () => prepare("No pictures.", PNG),
    /a\/list\.png: No article in this import uses this image/,
  );
  // A name with a space is written percent-encoded in Markdown.
  const [spaced] = prepare("![The list](my%20list.png)", PNG, "a/my list.png");
  assert.match(spaced!.images[0]!.storageKey, /-my-list\.png$/);
});

test("an empty directory is an error, not a silent no-op", async () => {
  const empty = await mkdtemp(join(tmpdir(), "blog-import-empty-"));
  try {
    await assert.rejects(
      importMarkdownBlog({ dir: empty }),
      /No \.md files found/,
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});
