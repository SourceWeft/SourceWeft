import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, test } from "vitest";
import {
  type ListBlogAdminPostsInput,
  listBlogAdminPostsQuerySchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The admin's blog list against real PostgreSQL: one entry per article, with
 * all its language versions. One isolated database is shared across the file,
 * so list assertions are scoped by a distinct search term, or, without one,
 * compared with what the table holds. Ids avoid `_` and `%` so the
 * literal-search test owns them. Needs a database; runs under
 * vitest.database.config.ts (pnpm test:database).
 */

let schema: typeof import("@sourceweft/db");
let repo: typeof import("./repository");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("blog_admin");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  repo = await import("./repository");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

async function insertPost(options: {
  articleId: string;
  locale?: string;
  slug?: string;
  title?: string;
  status?: "draft" | "published" | "archived";
  syncEnabled?: boolean;
  syncedAt?: string;
}): Promise<void> {
  const locale = options.locale ?? "en";
  await schema.database.query(
    `insert into blog_posts (
       id, article_id, locale, slug, title, status, sync_enabled, synced_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`,
    [
      randomUUID(),
      options.articleId,
      locale,
      options.slug ?? options.articleId,
      options.title ?? options.articleId,
      options.status ?? "draft",
      options.syncEnabled ?? true,
      options.syncedAt ?? "2026-01-01T00:00:00.000Z",
    ],
  );
}

function list(query: Record<string, string | number>) {
  const input: ListBlogAdminPostsInput =
    listBlogAdminPostsQuerySchema.parse(query);
  return repo.listBlogArticlesForAdmin(input);
}

const idsOf = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => item.articleId);

test("pages by article, with the total on every page", async () => {
  for (let i = 0; i < 21; i += 1) {
    const articleId = `paged-${String(i).padStart(2, "0")}`;
    await insertPost({ articleId, locale: "en" });
    await insertPost({ articleId, locale: "zh-CN" });
  }

  const pages = await Promise.all(
    [1, 2, 3].map((page) => list({ q: "paged-", page, pageSize: 20 })),
  );

  assert.deepEqual(
    pages.map((page) => page.items.length),
    [20, 1, 0],
  );
  assert.deepEqual(
    pages.map((page) => page.total),
    [21, 21, 21],
  );
});

test("articles synced at the same time come in articleId order, once each", async () => {
  // Inserted out of order; 21 of them so the tie crosses a page boundary.
  const ids = Array.from(
    { length: 21 },
    (_, i) => `tied-${String(i).padStart(2, "0")}`,
  );
  for (const articleId of [...ids].reverse()) await insertPost({ articleId });

  const first = await list({ q: "tied-", page: 1 });
  const second = await list({ q: "tied-", page: 2 });

  assert.deepEqual([...idsOf(first), ...idsOf(second)], ids);
});

test("an article sits where its newest version does; versions come in locale order", async () => {
  await insertPost({
    articleId: "order-a",
    locale: "zh-TW",
    syncedAt: "2026-02-01T00:00:00.000Z",
  });
  await insertPost({
    articleId: "order-a",
    locale: "en",
    syncedAt: "2026-02-01T00:00:00.000Z",
  });
  await insertPost({
    articleId: "order-a",
    locale: "zh-CN",
    syncedAt: "2026-02-03T00:00:00.000Z",
  });
  await insertPost({
    articleId: "order-b",
    syncedAt: "2026-02-02T00:00:00.000Z",
  });

  const result = await list({ q: "order-" });

  assert.deepEqual(idsOf(result), ["order-a", "order-b"]);
  assert.deepEqual(
    result.items[0]?.versions.map((version) => version.locale),
    ["en", "zh-CN", "zh-TW"],
  );
  assert.equal(result.items[0]?.versions[0]?.source, "notion");
});

test("q matches any version's title or slug, any case, and keeps every version", async () => {
  await insertPost({ articleId: "search-a", locale: "en", title: "Weaving" });
  await insertPost({
    articleId: "search-a",
    locale: "zh-CN",
    title: "织网 Loom",
    slug: "zhiwang-spindle",
  });
  await insertPost({ articleId: "search-a", locale: "zh-TW", title: "織網" });

  for (const q of ["织网 loom", "ZHIWANG-SPIN", "SEARCH-A"]) {
    const result = await list({ q });
    assert.deepEqual(idsOf(result), ["search-a"], q);
    assert.equal(result.total, 1, q);
    assert.deepEqual(
      result.items[0]?.versions.map((version) => version.locale),
      ["en", "zh-CN", "zh-TW"],
      q,
    );
  }
});

test("q is a literal substring, not a LIKE pattern", async () => {
  await insertPost({ articleId: "literal-a", title: "100% local" });
  await insertPost({ articleId: "literal-b", title: "1000 sources" });
  await insertPost({ articleId: "literal-c", title: "snake_case" });
  await insertPost({ articleId: "literal-d", title: "back\\slash" });

  assert.deepEqual(idsOf(await list({ q: "100%" })), ["literal-a"]);
  assert.deepEqual(idsOf(await list({ q: "_" })), ["literal-c"]);
  assert.deepEqual(idsOf(await list({ q: "\\" })), ["literal-d"]);
});

test("status splits published from hidden on sync, and finds drafts and archived", async () => {
  await insertPost({ articleId: "state-live", status: "published" });
  await insertPost({
    articleId: "state-hidden",
    status: "published",
    syncEnabled: false,
  });
  await insertPost({ articleId: "state-draft", status: "draft" });
  await insertPost({
    articleId: "state-archived",
    status: "archived",
    syncEnabled: false,
  });

  for (const [status, expected] of [
    ["published", "state-live"],
    ["hidden", "state-hidden"],
    ["draft", "state-draft"],
    ["archived", "state-archived"],
  ] as const) {
    const result = await list({ q: "state-", status });
    assert.deepEqual(idsOf(result), [expected], status);
    assert.equal(result.total, 1, status);
  }
});

test("q and status may be satisfied by different versions", async () => {
  await insertPost({
    articleId: "split-a",
    locale: "en",
    title: "Quokka",
    status: "draft",
  });
  await insertPost({
    articleId: "split-a",
    locale: "zh-CN",
    title: "短尾矮袋鼠",
    status: "published",
  });

  const result = await list({ q: "quokka", status: "published" });

  assert.deepEqual(idsOf(result), ["split-a"]);
  assert.equal(result.items[0]?.versions.length, 2);
});

/** How many articles have a post matching this fixed SQL condition. */
async function countArticles(condition = "true"): Promise<number> {
  const { rows } = await schema.database.query(
    `select count(distinct article_id)::int as total
       from blog_posts where ${condition}`,
  );
  return rows[0].total;
}

test("without a search, lists every article, or every one in a state", async () => {
  // Newer than anything else in the file, so these two lead the lists.
  await insertPost({
    articleId: "whole-hidden",
    status: "published",
    syncEnabled: false,
    syncedAt: "2027-01-01T00:00:00.000Z",
  });
  await insertPost({
    articleId: "whole-draft",
    syncedAt: "2027-01-02T00:00:00.000Z",
  });

  const all = await list({});
  const total = await countArticles();
  assert.equal(all.total, total);
  assert.equal(all.items.length, Math.min(total, 20));
  assert.deepEqual(idsOf(all).slice(0, 2), ["whole-draft", "whole-hidden"]);

  const hidden = await list({ status: "hidden" });
  assert.equal(
    hidden.total,
    await countArticles("status = 'published' and not sync_enabled"),
  );
  assert.equal(idsOf(hidden)[0], "whole-hidden");
  assert.ok(!idsOf(hidden).includes("whole-draft"));
});

test("reads one article with all its versions; an unknown id is null", async () => {
  await insertPost({ articleId: "one-a", locale: "zh-TW" });
  await insertPost({ articleId: "one-a", locale: "en" });
  await insertPost({ articleId: "one-b", locale: "en" });

  const article = await repo.getBlogArticleForAdmin("one-a");

  assert.equal(article?.articleId, "one-a");
  assert.deepEqual(
    article?.versions.map((version) => version.locale),
    ["en", "zh-TW"],
  );
  assert.equal(await repo.getBlogArticleForAdmin("one-missing"), null);
});
