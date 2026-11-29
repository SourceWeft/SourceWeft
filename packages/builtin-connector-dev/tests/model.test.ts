import assert from "node:assert/strict";
import test from "node:test";
import { DevError, type DevErrorCode } from "../src/errors";
import { MAX_METADATA_TERMS } from "../src/limits";
import { longSlug } from "./helpers/fake-dev";
import {
  articleUrl,
  contentHashOf,
  oneLine,
  parseArticle,
  parseArticleList,
  parseArticleListItem,
  parseOrg,
  parseTags,
  parseUser,
  toConnectorItem,
} from "../src/model";

/** A list item as dev.to serves it: `tag_list` an array, `tags` a string. */
function listItem(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type_of: "article",
    id: 101,
    title: "First post",
    description: "About it",
    slug: "first-post-1a2b",
    path: "/ben/first-post-1a2b",
    url: "https://dev.to/ben/first-post-1a2b",
    canonical_url: "https://dev.to/ben/first-post-1a2b",
    published_at: "2026-01-01T10:00:00Z",
    edited_at: null,
    tag_list: ["javascript", "webdev"],
    tags: "javascript, webdev",
    reading_time_minutes: 3,
    user: { name: "Ben Hall", username: "ben", user_id: 7 },
    ...overrides,
  };
}

/** A single read: the two tag keys swap and a body is added. */
function single(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...listItem(),
    tag_list: "javascript, webdev",
    tags: ["javascript", "webdev"],
    body_html: "<p>Body</p>",
    body_markdown: "Body",
    ...overrides,
  };
}

function codeOf(fn: () => unknown): DevErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof DevError, String(error));
    return error.code;
  }
  assert.fail("expected a DevError");
}

test("a list item parses with an array tag_list and a string tags", () => {
  assert.deepEqual(parseArticleListItem(listItem()), {
    id: 101,
    slug: "first-post-1a2b",
    title: "First post",
    url: "https://dev.to/ben/first-post-1a2b",
    canonicalUrl: "https://dev.to/ben/first-post-1a2b",
    publishedAt: "2026-01-01T10:00:00Z",
    editedAt: null,
    tags: ["javascript", "webdev"],
    username: "ben",
    userName: "Ben Hall",
    organization: null,
    readingTimeMinutes: 3,
  });
});

test("a single read parses with a string tag_list and an array tags, plus the body", () => {
  const article = parseArticle(single({ edited_at: "2026-01-03T10:00:00Z" }));
  assert.deepEqual(article.tags, ["javascript", "webdev"]);
  assert.equal(article.editedAt, "2026-01-03T10:00:00Z");
  assert.equal(article.bodyHtml, "<p>Body</p>");
  assert.ok(!("body_markdown" in article));
  assert.ok(!Object.values(article).includes("Body"));
});

test("an organization is read when present and null otherwise", () => {
  const withOrg = parseArticleListItem(
    listItem({
      organization: { name: "Acme Inc", username: "acme", slug: "acme" },
    }),
  );
  assert.equal(withOrg.organization, "Acme Inc");
  assert.equal(
    parseArticleListItem(listItem({ organization: null })).organization,
    null,
  );
  assert.equal(
    codeOf(() => parseArticleListItem(listItem({ organization: "acme" }))),
    "BAD_RESPONSE",
  );
});

test("missing optional fields become null", () => {
  const item = parseArticleListItem(
    listItem({
      canonical_url: undefined,
      edited_at: undefined,
      reading_time_minutes: undefined,
    }),
  );
  assert.equal(item.canonicalUrl, null);
  assert.equal(item.editedAt, null);
  assert.equal(item.readingTimeMinutes, null);
});

test("parsers reject wrong types and missing identifying fields with BAD_RESPONSE", () => {
  const bad: Record<string, unknown>[] = [
    listItem({ id: "101" }),
    listItem({ id: 1.5 }),
    listItem({ id: 0 }),
    listItem({ id: -3 }),
    listItem({ id: 10_000_000_000 }),
    listItem({ id: Number.NaN }),
    listItem({ url: undefined }),
    listItem({ url: 5 }),
    listItem({ published_at: undefined }),
    listItem({ published_at: "yesterday" }),
    listItem({ published_at: null }),
    listItem({ edited_at: "soon" }),
    listItem({ edited_at: 5 }),
    listItem({ title: 5 }),
    listItem({ title: undefined }),
    listItem({ slug: undefined }),
    listItem({ canonical_url: 5 }),
    listItem({ user: undefined }),
    listItem({ user: { username: "ben" } }),
    listItem({ user: { name: "Ben" } }),
    listItem({ reading_time_minutes: "3" }),
    listItem({ tag_list: undefined, tags: undefined }),
    listItem({ tag_list: [1, 2], tags: undefined }),
  ];
  for (const raw of bad) {
    assert.equal(
      codeOf(() => parseArticleListItem(raw)),
      "BAD_RESPONSE",
      JSON.stringify(raw),
    );
  }
  for (const raw of [null, undefined, 5, "x", [], true]) {
    assert.equal(
      codeOf(() => parseArticleListItem(raw)),
      "BAD_RESPONSE",
    );
    assert.equal(
      codeOf(() => parseArticle(raw)),
      "BAD_RESPONSE",
    );
  }
  assert.equal(
    codeOf(() => parseArticle(single({ body_html: undefined }))),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseArticle(single({ body_html: 5 }))),
    "BAD_RESPONSE",
  );
});

test("parseTags gives the same sorted array for both shapes", () => {
  const expected = ["a", "b", "c"];
  assert.deepEqual(parseTags(["c", "a", "b"], "c, a, b"), expected);
  assert.deepEqual(parseTags("c, a, b", ["c", "a", "b"]), expected);
  assert.deepEqual(parseTags("c,a,b"), expected);
  assert.deepEqual(parseTags(["b", "c", "a"]), expected);
  assert.deepEqual(parseTags([], ""), []);
  assert.deepEqual(parseTags("", []), []);
  assert.deepEqual(parseTags(" a ,, b ,"), ["a", "b"]);
  assert.deepEqual(parseTags(["b", "a", "b"]), ["a", "b"]);
});

test("parseTags rejects neither-shape input and non-string entries", () => {
  assert.equal(
    codeOf(() => parseTags(undefined, undefined)),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseTags(null, 5)),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseTags([1, "a"])),
    "BAD_RESPONSE",
  );
});

test("a tag is one line and the tag count is bounded", () => {
  assert.deepEqual(parseTags(["a\n## b"]), ["a ## b"]);
  const many = Array.from({ length: 5_000 }, (_, i) => `t${i}`);
  assert.ok(codeOf(() => parseTags(many)) === "BAD_RESPONSE");
});

test("a list item and a single read of one article carry the same tags and hash", () => {
  const a = parseArticleListItem(listItem());
  const b = parseArticle(single());
  assert.deepEqual(a.tags, b.tags);
  assert.equal(contentHashOf(a), contentHashOf(b));
  assert.match(contentHashOf(a), /^[0-9a-f]{64}$/);
});

test("the hash changes with edited_at, title, url, canonical url, published_at, id or a tag", () => {
  const base = contentHashOf(parseArticleListItem(listItem()));
  const variants: Record<string, unknown>[] = [
    { edited_at: "2026-02-01T00:00:00Z" },
    { title: "Other" },
    { url: "https://dev.to/ben/other" },
    { canonical_url: "https://example.org/x" },
    { canonical_url: null },
    { published_at: "2026-01-01T10:00:01Z" },
    { id: 102 },
    { tag_list: ["javascript"], tags: "javascript" },
    { tag_list: ["javascript", "webdev", "x"], tags: "javascript, webdev, x" },
  ];
  const seen = new Set([base]);
  for (const v of variants) {
    const hash = contentHashOf(parseArticleListItem(listItem(v)));
    assert.ok(!seen.has(hash), JSON.stringify(v));
    seen.add(hash);
  }
});

test("the hash ignores the order of tags and fields that are not hashed", () => {
  const base = contentHashOf(parseArticleListItem(listItem()));
  assert.equal(
    contentHashOf(
      parseArticleListItem(
        listItem({
          tag_list: ["webdev", "javascript"],
          description: "changed",
          reading_time_minutes: 99,
          user: { name: "Someone", username: "other" },
        }),
      ),
    ),
    base,
  );
});

test("the hash separators cannot be forged by the values", () => {
  const hashOf = (overrides: Record<string, unknown>) =>
    contentHashOf(parseArticleListItem(listItem(overrides)));
  // A NUL or U+0001 in a title is flattened to a space by oneLine, so it can
  // never act as a field separator.
  assert.equal(hashOf({ title: "a\u0000b" }), hashOf({ title: "a b" }));
  assert.equal(hashOf({ title: "a\u0001b" }), hashOf({ title: "a b" }));
  // Tag boundaries are part of the hash: ["ab"] is not ["a", "b"].
  assert.notEqual(
    hashOf({ tag_list: ["ab"], tags: "ab" }),
    hashOf({ tag_list: ["a", "b"], tags: "a, b" }),
  );
});

test("a list item and a single read hash alike with edited_at and an organization", () => {
  const organization = { name: "Acme Inc", username: "acme", slug: "acme" };
  const edited = "2026-01-03T10:00:00Z";
  const a = parseArticleListItem(listItem({ edited_at: edited, organization }));
  const b = parseArticle(single({ edited_at: edited, organization }));
  assert.equal(a.editedAt, edited);
  assert.equal(a.organization, "Acme Inc");
  assert.equal(contentHashOf(a), contentHashOf(b));
  assert.equal(toConnectorItem(a).contentHash, toConnectorItem(b).contentHash);
});

test("a slug outside the plain slug shape is BAD_RESPONSE", () => {
  for (const slug of [
    "",
    "a/b",
    "a b",
    "a\nb",
    "a[b](c)",
    "é",
    "x".repeat(256),
    5,
  ]) {
    assert.equal(
      codeOf(() => parseArticleListItem(listItem({ slug }))),
      "BAD_RESPONSE",
      String(slug).slice(0, 20),
    );
  }
  assert.equal(
    parseArticleListItem(listItem({ slug: "a_b-C9" })).slug,
    "a_b-C9",
  );
  // Real slugs run well past 100 characters; the bound is 255.
  for (const length of [100, 101, 210, 255]) {
    assert.equal(
      parseArticleListItem(listItem({ slug: longSlug(length) })).slug.length,
      length,
    );
  }
});

test("a 255-character slug is a valid article url, metadata and hash", () => {
  const slug = longSlug(255);
  const url = `https://dev.to/ben/${slug}`;
  assert.equal(articleUrl(url), url);
  const item = parseArticleListItem(listItem({ slug, url }));
  const out = toConnectorItem(item);
  assert.equal(out.externalUri, url);
  assert.equal(out.metadata.slug, slug);
  assert.match(out.contentHash as string, /^[0-9a-f]{64}$/);
});

test("parseUser keeps only username and name and never exposes email", () => {
  const user = parseUser({
    type_of: "user",
    id: 1,
    username: "ben",
    name: "Ben Hall",
    email: "ben@private.example",
    github_username: "ben",
  });
  assert.deepEqual(user, { username: "ben", name: "Ben Hall" });
  assert.deepEqual(Object.keys(user).sort(), ["name", "username"]);
  assert.ok(!JSON.stringify(user).includes("private.example"));
  assert.equal(
    codeOf(() => parseUser({ username: "ben" })),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseUser({ name: "Ben", email: "x@y.z" })),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseUser("x")),
    "BAD_RESPONSE",
  );
});

test("a parser error for a user never echoes the email", () => {
  try {
    parseUser({ email: "leak@private.example" });
  } catch (error) {
    assert.ok(!String((error as Error).message).includes("leak"));
    assert.ok(!JSON.stringify(error).includes("leak"));
    return;
  }
  assert.fail("expected an error");
});

test("parseOrg keeps username and name", () => {
  assert.deepEqual(
    parseOrg({ type_of: "organization", username: "acme", name: "Acme Inc" }),
    { username: "acme", name: "Acme Inc" },
  );
  assert.equal(
    codeOf(() => parseOrg({ name: "Acme" })),
    "BAD_RESPONSE",
  );
  assert.equal(
    codeOf(() => parseOrg(null)),
    "BAD_RESPONSE",
  );
});

test("parseArticleList needs an array and parses every item", () => {
  assert.deepEqual(parseArticleList([]), []);
  const list = parseArticleList([listItem(), listItem({ id: 102 })]);
  assert.deepEqual(
    list.map((a) => a.id),
    [101, 102],
  );
  for (const body of [
    { error: "Pagination offset limited to 30000", status: 400 },
    {},
    null,
    "x",
    5,
  ]) {
    assert.equal(
      codeOf(() => parseArticleList(body)),
      "BAD_RESPONSE",
    );
  }
  // One bad item fails the whole list; there is never a partial result.
  assert.equal(
    codeOf(() => parseArticleList([listItem(), listItem({ id: "x" })])),
    "BAD_RESPONSE",
  );
});

test("oneLine collapses whitespace, control and bidi characters", () => {
  assert.equal(oneLine("a\n\n## b\t\u0000c‮d"), "a ## b cd");
  assert.equal(oneLine("  x  "), "x");
});

test("a title is one line and long text is capped", () => {
  const item = parseArticleListItem(listItem({ title: "A\r\n---\n[x](y)" }));
  assert.equal(item.title, "A --- [x](y)");
  assert.ok(
    parseArticleListItem(listItem({ title: "x".repeat(100_000) })).title
      .length <= 1_000,
  );
});

test("toConnectorItem describes the article", () => {
  const item = parseArticleListItem(
    listItem({
      edited_at: "2026-01-03T10:00:00Z",
      organization: { name: "Acme Inc", username: "acme" },
      canonical_url: "https://example.org/original",
    }),
  );
  const out = toConnectorItem(item);
  assert.equal(out.externalId, "dev:article:101");
  assert.equal(out.externalUri, "https://dev.to/ben/first-post-1a2b");
  assert.equal(out.title, "First post");
  assert.equal(out.mimeType, "text/markdown");
  assert.equal(out.sizeBytes, null);
  assert.equal(out.contentHash, contentHashOf(item));
  assert.equal(
    out.externalUpdatedAt?.toISOString(),
    "2026-01-03T10:00:00.000Z",
  );
  assert.deepEqual(out.metadata, {
    devId: 101,
    slug: "first-post-1a2b",
    username: "ben",
    organization: "Acme Inc",
    tags: ["javascript", "webdev"],
    publishedAt: "2026-01-01T10:00:00.000Z",
    editedAt: "2026-01-03T10:00:00.000Z",
    canonicalUrl: "https://example.org/original",
    readingTimeMinutes: 3,
  });
});

test("a never-edited article uses published_at and null editedAt", () => {
  const out = toConnectorItem(parseArticleListItem(listItem()));
  assert.equal(
    out.externalUpdatedAt?.toISOString(),
    "2026-01-01T10:00:00.000Z",
  );
  assert.equal(out.metadata.editedAt, null);
  assert.equal(out.metadata.organization, null);
});

test("an untitled article gets the fallback title", () => {
  assert.equal(
    toConnectorItem(parseArticleListItem(listItem({ title: " \n " }))).title,
    "Untitled",
  );
});

test("metadata tags are capped at MAX_METADATA_TERMS", () => {
  const tags = Array.from(
    { length: 80 },
    (_, i) => `tag${String(i).padStart(2, "0")}`,
  );
  const out = toConnectorItem(
    parseArticleListItem(listItem({ tag_list: tags, tags: tags.join(", ") })),
  );
  assert.equal((out.metadata.tags as string[]).length, MAX_METADATA_TERMS);
  assert.equal(MAX_METADATA_TERMS, 50);
});

test("a canonical url that is not https is not put in metadata", () => {
  for (const canonical of [
    "javascript:alert(1)",
    "http://example.org/x",
    "https://u:p@example.org/",
    "not a url",
  ]) {
    const out = toConnectorItem(
      parseArticleListItem(listItem({ canonical_url: canonical })),
    );
    assert.equal(out.metadata.canonicalUrl, null, canonical);
  }
});

test("articleUrl accepts only https://dev.to/…", () => {
  assert.equal(
    articleUrl("https://dev.to/ben/post-1a2b"),
    "https://dev.to/ben/post-1a2b",
  );
  assert.equal(
    articleUrl("https://dev.to/ben/post?x=1#h"),
    "https://dev.to/ben/post?x=1#h",
  );
});

test("hostile article urls throw LINK_INVALID", () => {
  const hostile = [
    "https://evil.example/ben/post",
    "https://dev.to.evil.example/ben/post",
    "https://evildev.to/ben/post",
    "https://sub.dev.to/ben/post",
    "http://dev.to/ben/post",
    "https://user@dev.to/ben/post",
    "https://user:pw@dev.to/ben/post",
    "https://dev.to@evil.example/ben/post",
    "https://dev.to:8443/ben/post",
    "https://dev.to:443/ben/post",
    "https://dev.to\\@evil.example/",
    "https://dev.to",
    "//dev.to/ben/post",
    "/ben/post",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://dev.to/ben/post with space",
    "https://dev.to/ben/post\nx",
    "https://dev.to/\u0000",
    "https://dev.to/é",
    "",
    `https://dev.to/${"a".repeat(3_000)}`,
  ];
  for (const url of hostile) {
    assert.equal(
      codeOf(() => articleUrl(url)),
      "LINK_INVALID",
      url.slice(0, 60),
    );
    // The same url on an item fails the scan's item builder (an empty url
    // never parses, which is BAD_RESPONSE).
    if (url === "") continue;
    const item = parseArticleListItem(listItem({ url }));
    assert.equal(
      codeOf(() => toConnectorItem(item)),
      "LINK_INVALID",
    );
  }
});

test("LINK_INVALID messages never contain the url", () => {
  try {
    articleUrl("https://evil.example/secret-path");
  } catch (error) {
    assert.ok(!(error as Error).message.includes("evil"));
    return;
  }
  assert.fail("expected an error");
});
