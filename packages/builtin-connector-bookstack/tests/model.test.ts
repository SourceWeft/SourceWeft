import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BookstackError } from "../src/errors";
import { MAX_METADATA_TERMS } from "../src/limits";
import {
  contentHashOf,
  oneLine,
  parseBook,
  parseChapter,
  parseListEnvelope,
  parsePage,
  parsePageListItem,
  toConnectorItem,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPage,
  type BookstackPageListItem,
} from "../src/model";

const SITE = "https://docs.example";

/** Shapes written from the documented examples (demo.bookstackapp.com/api/docs). */
const inChapterRaw = {
  id: 100,
  book_id: 1,
  chapter_id: 10,
  name: "Intro",
  slug: "intro",
  priority: 1,
  draft: false,
  revision_count: 3,
  template: false,
  created_at: "2026-01-01T00:00:00.000000Z",
  updated_at: "2026-01-02T03:04:05.000000Z",
  created_by: 1,
  updated_by: 1,
  owned_by: 1,
  editor: "wysiwyg",
  book_slug: "handbook",
};

const bookRaw = {
  id: 1,
  name: "Handbook",
  slug: "handbook",
  description: "All about it",
  created_at: "2026-01-01T00:00:00.000000Z",
  updated_at: "2026-01-01T00:00:00.000000Z",
  created_by: 1,
  updated_by: 1,
  owned_by: 1,
  cover: null,
};

const chapterRaw = {
  id: 10,
  book_id: 1,
  name: "Basics",
  slug: "basics",
  description: "",
  priority: 1,
  created_at: "2026-01-01T00:00:00.000000Z",
  updated_at: "2026-01-01T00:00:00.000000Z",
  created_by: 1,
  updated_by: 1,
  owned_by: 1,
  book_slug: "handbook",
};

const pageRaw = {
  id: 100,
  book_id: 1,
  chapter_id: 10,
  name: "Intro",
  slug: "intro",
  html: "<p>Hello</p>",
  raw_html: "<p>Hello</p>",
  markdown: "# SECRET API MARKDOWN",
  priority: 1,
  draft: false,
  revision_count: 3,
  template: false,
  created_at: "2026-01-01T00:00:00.000000Z",
  updated_at: "2026-01-02T03:04:05.000000Z",
  created_by: { id: 1, name: "Admin", slug: "admin" },
  updated_by: { id: 1, name: "Admin", slug: "admin" },
  owned_by: { id: 1, name: "Admin", slug: "admin" },
  editor: "wysiwyg",
  tags: [{ name: "audience", value: "everyone", order: 0 }],
  comments: { active_threads: [], archived_threads: [] },
};

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

function badResponse(fn: () => unknown): void {
  assert.equal(code(fn), "BAD_RESPONSE");
}

const book: BookstackBook = { id: 1, name: "Handbook", slug: "handbook" };
const chapter: BookstackChapter = {
  id: 10,
  bookId: 1,
  name: "Basics",
  slug: "basics",
};

function listItem(
  overrides: Partial<BookstackPageListItem> = {},
): BookstackPageListItem {
  return { ...parsePageListItem(inChapterRaw), ...overrides };
}

function pageOf(overrides: Partial<BookstackPage> = {}): BookstackPage {
  return { ...parsePage(pageRaw), ...overrides };
}

// ------------------------------------------------------------- parsers

test("a page list item in a chapter parses to the typed shape", () => {
  assert.deepEqual(parsePageListItem(inChapterRaw), {
    id: 100,
    bookId: 1,
    chapterId: 10,
    name: "Intro",
    slug: "intro",
    bookSlug: "handbook",
    draft: false,
    template: false,
    createdAt: "2026-01-01T00:00:00.000000Z",
    updatedAt: "2026-01-02T03:04:05.000000Z",
  });
});

test("a chapter_id of 0 or null means no chapter", () => {
  assert.equal(
    parsePageListItem({ ...inChapterRaw, chapter_id: 0 }).chapterId,
    null,
  );
  assert.equal(
    parsePageListItem({ ...inChapterRaw, chapter_id: null }).chapterId,
    null,
  );
});

test("drafts and templates are carried, not dropped", () => {
  const item = parsePageListItem({
    ...inChapterRaw,
    chapter_id: 0,
    draft: true,
    template: true,
  });
  assert.equal(item.draft, true);
  assert.equal(item.template, true);
});

test("a page list item with a malformed shape is BAD_RESPONSE", () => {
  const cases: Record<string, unknown> = {
    "not an object": "page",
    null: null,
    array: [],
    "string id": { ...inChapterRaw, id: "100" },
    "non-integer id": { ...inChapterRaw, id: 1.5 },
    "zero id": { ...inChapterRaw, id: 0 },
    "negative id": { ...inChapterRaw, id: -3 },
    "unsafe id": { ...inChapterRaw, id: 2 ** 60 },
    "string book_id": { ...inChapterRaw, book_id: "1" },
    "string chapter_id": { ...inChapterRaw, chapter_id: "10" },
    "negative chapter_id": { ...inChapterRaw, chapter_id: -1 },
    "fractional chapter_id": { ...inChapterRaw, chapter_id: 1.5 },
    "missing chapter_id": { ...inChapterRaw, chapter_id: undefined },
    "numeric name": { ...inChapterRaw, name: 5 },
    "missing slug": { ...inChapterRaw, slug: undefined },
    "numeric book_slug": { ...inChapterRaw, book_slug: 5 },
    "null book_slug": { ...inChapterRaw, book_slug: null },
    "string draft": { ...inChapterRaw, draft: "false" },
    "missing template": { ...inChapterRaw, template: undefined },
    "missing updated_at": { ...inChapterRaw, updated_at: undefined },
    "null updated_at": { ...inChapterRaw, updated_at: null },
    "unparsable updated_at": { ...inChapterRaw, updated_at: "yesterday" },
    "impossible updated_at": {
      ...inChapterRaw,
      updated_at: "2026-13-45T00:00:00Z",
    },
    "missing created_at": { ...inChapterRaw, created_at: undefined },
  };
  for (const [label, raw] of Object.entries(cases)) {
    assert.equal(
      code(() => parsePageListItem(raw)),
      "BAD_RESPONSE",
      label,
    );
  }
});

test("a page list item without book_slug is accepted with bookSlug null", () => {
  const item = parsePageListItem({ ...inChapterRaw, book_slug: undefined });
  assert.equal(item.bookSlug, null);
  assert.equal(item.id, 100);
  const withSlug = parsePageListItem(inChapterRaw);
  assert.equal(withSlug.bookSlug, "handbook");
});

test("names are collapsed to one line, slugs are kept as sent", () => {
  const item = parsePageListItem({
    ...inChapterRaw,
    name: "A\n\n## B\u0000\t‮C",
    slug: "../x",
  });
  assert.equal(item.name, "A ## B C");
  assert.equal(item.slug, "../x");
});

test("a page read parses to a list-item shape plus html and tags, without book_slug or markdown", () => {
  const page = parsePage(pageRaw);
  assert.equal(page.html, "<p>Hello</p>");
  assert.deepEqual(page.tags, [{ name: "audience", value: "everyone" }]);
  assert.equal(page.chapterId, 10);
  assert.equal(page.bookId, 1);
  assert.ok(!("markdown" in page));
  assert.ok(!("bookSlug" in page));
});

test("a page read directly in a book, a draft and a template parse", () => {
  const direct = parsePage({ ...pageRaw, chapter_id: 0, tags: [] });
  assert.equal(direct.chapterId, null);
  assert.deepEqual(direct.tags, []);
  const draft = parsePage({ ...pageRaw, draft: true, template: true });
  assert.equal(draft.draft, true);
  assert.equal(draft.template, true);
});

test("a page read with a malformed shape is BAD_RESPONSE", () => {
  const cases: Record<string, unknown> = {
    "missing html": { ...pageRaw, html: undefined },
    "numeric html": { ...pageRaw, html: 5 },
    "missing tags": { ...pageRaw, tags: undefined },
    "tags not an array": { ...pageRaw, tags: {} },
    "tag without a name": { ...pageRaw, tags: [{ value: "x" }] },
    "tag with a numeric value": {
      ...pageRaw,
      tags: [{ name: "a", value: 5 }],
    },
    "tag that is a string": { ...pageRaw, tags: ["a"] },
    "string id": { ...pageRaw, id: "100" },
    "missing updated_at": { ...pageRaw, updated_at: undefined },
  };
  for (const [label, raw] of Object.entries(cases)) {
    assert.equal(
      code(() => parsePage(raw)),
      "BAD_RESPONSE",
      label,
    );
  }
});

test("tag names and values are one line and empty tags are dropped", () => {
  const page = parsePage({
    ...pageRaw,
    tags: [
      { name: "a\n## b", value: "c\n---\n[x](y)", order: 0 },
      { name: "plain", value: "", order: 1 },
      { name: " ", value: "orphan", order: 2 },
    ],
  });
  assert.deepEqual(page.tags, [
    { name: "a ## b", value: "c --- [x](y)" },
    { name: "plain", value: "" },
  ]);
});

test("parseBook and parseChapter accept the documented shapes", () => {
  assert.deepEqual(parseBook(bookRaw), book);
  assert.deepEqual(parseChapter(chapterRaw), chapter);
});

test("parseBook and parseChapter reject malformed shapes", () => {
  for (const raw of [
    null,
    [],
    { ...bookRaw, id: "1" },
    { ...bookRaw, id: 0 },
    { ...bookRaw, id: 1.5 },
    { ...bookRaw, name: undefined },
    { ...bookRaw, slug: 3 },
  ]) {
    badResponse(() => parseBook(raw));
  }
  for (const raw of [
    null,
    [],
    { ...chapterRaw, id: "10" },
    { ...chapterRaw, book_id: 0 },
    { ...chapterRaw, book_id: "1" },
    { ...chapterRaw, name: undefined },
    { ...chapterRaw, slug: undefined },
  ]) {
    badResponse(() => parseChapter(raw));
  }
});

test("book and chapter names are one line", () => {
  assert.equal(parseBook({ ...bookRaw, name: "B\n# x" }).name, "B # x");
  assert.equal(parseChapter({ ...chapterRaw, name: "C\r\n---" }).name, "C ---");
});

test("parseListEnvelope returns the data array and the total", () => {
  assert.deepEqual(parseListEnvelope({ data: [1, 2], total: 7 }), {
    data: [1, 2],
    total: 7,
  });
  assert.deepEqual(parseListEnvelope({ data: [], total: 0 }), {
    data: [],
    total: 0,
  });
});

test("parseListEnvelope rejects a bad envelope", () => {
  for (const body of [
    null,
    "x",
    [],
    {},
    { data: {}, total: 1 },
    { data: "x", total: 1 },
    { data: [], total: "1" },
    { data: [], total: -1 },
    { data: [], total: 1.5 },
    { data: [] },
  ]) {
    badResponse(() => parseListEnvelope(body));
  }
});

test("oneLine collapses whitespace, controls and bidi overrides", () => {
  assert.equal(oneLine("  a\n\nb\t\u0007c‮  "), "a b c");
  assert.equal(oneLine("\n\n"), "");
});

// ---------------------------------------------------------------- hash

function expectedHash(parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

test("the hash is the documented sha256 over the documented fields", () => {
  assert.equal(
    contentHashOf({ page: listItem(), book, chapter }),
    expectedHash([
      "100",
      "2026-01-02T03:04:05.000000Z",
      "Intro",
      "intro",
      "1",
      "Handbook",
      "handbook",
      "10",
      "Basics",
    ]),
  );
});

test("a page directly in a book hashes empty chapter fields", () => {
  assert.equal(
    contentHashOf({
      page: listItem({ chapterId: null }),
      book,
      chapter: null,
    }),
    expectedHash([
      "100",
      "2026-01-02T03:04:05.000000Z",
      "Intro",
      "intro",
      "1",
      "Handbook",
      "handbook",
      "",
      "",
    ]),
  );
});

test("the hash changes with every field it covers", () => {
  const base = contentHashOf({ page: listItem(), book, chapter });
  const variants: Record<string, string> = {
    "updated time": contentHashOf({
      page: listItem({ updatedAt: "2026-01-03T00:00:00.000000Z" }),
      book,
      chapter,
    }),
    "page name": contentHashOf({
      page: listItem({ name: "Intro 2" }),
      book,
      chapter,
    }),
    "page slug": contentHashOf({
      page: listItem({ slug: "intro-2" }),
      book,
      chapter,
    }),
    "page id": contentHashOf({
      page: listItem({ id: 101 }),
      book,
      chapter,
    }),
    "book name": contentHashOf({
      page: listItem(),
      book: { ...book, name: "Handbook 2" },
      chapter,
    }),
    "book slug": contentHashOf({
      page: listItem(),
      book: { ...book, slug: "handbook-2" },
      chapter,
    }),
    "book id": contentHashOf({
      page: listItem({ bookId: 2 }),
      book: { ...book, id: 2 },
      chapter: { ...chapter, bookId: 2 },
    }),
    "chapter name": contentHashOf({
      page: listItem(),
      book,
      chapter: { ...chapter, name: "Basics 2" },
    }),
    "chapter id": contentHashOf({
      page: listItem({ chapterId: 11 }),
      book,
      chapter: { ...chapter, id: 11 },
    }),
    "chapter removed": contentHashOf({
      page: listItem({ chapterId: null }),
      book,
      chapter: null,
    }),
  };
  const seen = new Set<string>([base]);
  for (const [label, hash] of Object.entries(variants)) {
    assert.notEqual(hash, base, label);
    seen.add(hash);
  }
  assert.equal(seen.size, 1 + Object.keys(variants).length);
});

test("tags are not part of the hash: a list item and a page read hash alike", () => {
  const scan = contentHashOf({ page: listItem(), book, chapter });
  const extract = contentHashOf({ page: pageOf(), book, chapter });
  assert.equal(extract, scan);
  assert.equal(
    contentHashOf({
      page: pageOf({ tags: [{ name: "other", value: "tags" }] }),
      book,
      chapter,
      tags: [{ name: "more", value: "tags" }],
    }),
    scan,
  );
});

test("a page that does not belong to the book or chapter given is BAD_RESPONSE", () => {
  badResponse(() =>
    contentHashOf({ page: listItem({ bookId: 2 }), book, chapter }),
  );
  badResponse(() =>
    contentHashOf({ page: listItem({ chapterId: 11 }), book, chapter }),
  );
  badResponse(() => contentHashOf({ page: listItem(), book, chapter: null }));
  badResponse(() =>
    contentHashOf({ page: listItem({ chapterId: null }), book, chapter }),
  );
  badResponse(() =>
    contentHashOf({
      page: listItem(),
      book,
      chapter: { ...chapter, bookId: 2 },
    }),
  );
});

// ------------------------------------------------------ toConnectorItem

test("toConnectorItem describes a page in a chapter", () => {
  const item = toConnectorItem({ page: listItem(), book, chapter }, SITE);
  assert.equal(item.externalId, "bookstack:page:100");
  assert.equal(
    item.externalUri,
    "https://docs.example/books/handbook/page/intro",
  );
  assert.equal(item.title, "Intro");
  assert.equal(item.mimeType, "text/markdown");
  assert.equal(item.sizeBytes, null);
  assert.ok(item.externalUpdatedAt instanceof Date);
  assert.equal(
    item.externalUpdatedAt.toISOString(),
    "2026-01-02T03:04:05.000Z",
  );
  assert.equal(
    item.contentHash,
    contentHashOf({ page: listItem(), book, chapter }),
  );
  assert.deepEqual(item.metadata, {
    siteHost: "docs.example",
    bookstackId: 100,
    bookId: 1,
    bookName: "Handbook",
    bookSlug: "handbook",
    chapterId: 10,
    chapterName: "Basics",
    slug: "intro",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T03:04:05.000Z",
  });
});

test("a page directly in a book has no chapter metadata", () => {
  const item = toConnectorItem(
    { page: listItem({ chapterId: null }), book, chapter: null },
    SITE,
  );
  assert.ok(!("chapterId" in item.metadata));
  assert.ok(!("chapterName" in item.metadata));
  assert.equal(item.metadata.bookId, 1);
});

test("the url is built from the validated site base and slugs, subfolder kept", () => {
  const item = toConnectorItem(
    {
      page: listItem({ slug: "a~b.c-d_e" }),
      book: { ...book, slug: "Hand-book" },
      chapter,
    },
    "https://Docs.Example/wiki/",
  );
  assert.equal(
    item.externalUri,
    "https://docs.example/wiki/books/Hand-book/page/a~b.c-d_e",
  );
  assert.equal(item.metadata.siteHost, "docs.example");
});

test("the url never comes from the response's own book_slug", () => {
  const item = toConnectorItem(
    { page: listItem({ bookSlug: "from-the-list" }), book, chapter },
    SITE,
  );
  assert.equal(
    item.externalUri,
    "https://docs.example/books/handbook/page/intro",
  );
});

test("an empty name becomes the title Untitled", () => {
  const item = toConnectorItem(
    { page: listItem({ name: "" }), book, chapter },
    SITE,
  );
  assert.equal(item.title, "Untitled");
});

test("tags from a page read appear in the metadata, capped", () => {
  const tags = Array.from({ length: MAX_METADATA_TERMS + 25 }, (_, i) => ({
    name: `t${i}`,
    value: `v${i}`,
  }));
  const item = toConnectorItem({ page: pageOf({ tags }), book, chapter }, SITE);
  const listed = item.metadata.tags as Array<{ name: string; value: string }>;
  assert.equal(listed.length, MAX_METADATA_TERMS);
  assert.deepEqual(listed[0], { name: "t0", value: "v0" });
  // A scan has only list items: no tags key at all.
  const scan = toConnectorItem({ page: listItem(), book, chapter }, SITE);
  assert.ok(!("tags" in scan.metadata));
  // Tags do not change the hash.
  assert.equal(item.contentHash, scan.contentHash);
});

test("a hostile slug is LINK_INVALID", () => {
  for (const slug of [
    "../etc",
    "a%2fb",
    "a b",
    "https://evil",
    "x".repeat(256),
    "",
  ]) {
    assert.equal(
      code(() =>
        toConnectorItem({ page: listItem({ slug }), book, chapter }, SITE),
      ),
      "LINK_INVALID",
      slug.slice(0, 20),
    );
    assert.equal(
      code(() =>
        toConnectorItem(
          { page: listItem(), book: { ...book, slug }, chapter },
          SITE,
        ),
      ),
      "LINK_INVALID",
      slug.slice(0, 20),
    );
  }
});
