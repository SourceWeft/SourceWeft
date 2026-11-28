import assert from "node:assert/strict";
import test from "node:test";
import { createBookstackClient, type BookstackClient } from "../src/client";
import { BookstackError, type BookstackErrorCode } from "../src/errors";
import { PAGE_SIZE } from "../src/limits";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
  type FakeBookstackOptions,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";

function harness(fake: Partial<FakeBookstackOptions> = {}): {
  fake: FakeBookstack;
  client: BookstackClient;
} {
  const fakeSite = createFakeBookstack({
    siteBase: SITE,
    ...sampleState(),
    ...fake,
  });
  const client = createBookstackClient({
    fetch: fakeSite.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: DEFAULT_TOKEN_SECRET,
    sleep: async () => undefined,
  });
  return { fake: fakeSite, client };
}

async function codeOf(promise: Promise<unknown>): Promise<BookstackErrorCode> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

test("listBooks and listChapters ask for a full sorted page and parse the items", async () => {
  const { fake, client } = harness();
  const books = await client.listBooks(0);
  assert.equal(books.total, 2);
  assert.deepEqual(
    books.items.map((book) => [book.id, book.name, book.slug]),
    [
      [1, "Handbook", "handbook"],
      [2, "Runbook", "runbook"],
    ],
  );
  assert.equal(fake.requests[0]!.path, "/api/books");
  assert.equal(fake.requests[0]!.query.count, String(PAGE_SIZE));
  assert.equal(fake.requests[0]!.query.offset, "0");
  assert.equal(fake.requests[0]!.query.sort, "+id");

  const chapters = await client.listChapters(0);
  assert.equal(chapters.total, 1);
  assert.deepEqual(chapters.items[0], {
    id: 10,
    bookId: 1,
    name: "Basics",
    slug: "basics",
  });
  const second = await client.listBooks(500);
  assert.deepEqual(second.items, []);
  assert.equal(fake.requests.at(-1)!.query.offset, "500");
});

test("listPages without a filter lists every visible page, drafts included", async () => {
  const { fake, client } = harness();
  const { items, total } = await client.listPages({ offset: 0 });
  assert.equal(total, 5);
  assert.deepEqual(
    items.map((page) => page.id),
    [100, 101, 102, 103, 104],
  );
  assert.equal(items[4]!.draft, true);
  assert.equal(items[0]!.chapterId, 10);
  assert.equal(items[2]!.chapterId, null);
  assert.equal(items[0]!.bookSlug, "handbook");
  const request = fake.requests[0]!;
  assert.deepEqual(Object.keys(request.query).sort(), [
    "count",
    "offset",
    "sort",
  ]);
});

test("listPages sends the book, chapter and page filters", async () => {
  const { fake, client } = harness();
  const byBook = await client.listPages({ offset: 0, bookId: 2 });
  assert.deepEqual(
    byBook.items.map((page) => page.id),
    [103],
  );
  assert.equal(fake.requests[0]!.query["filter[book_id]"], "2");

  const byChapter = await client.listPages({ offset: 0, chapterId: 10 });
  assert.deepEqual(
    byChapter.items.map((page) => page.id),
    [100, 101],
  );
  assert.equal(fake.requests[1]!.query["filter[chapter_id]"], "10");

  const byPage = await client.listPages({ offset: 0, pageId: 102 });
  assert.deepEqual(
    byPage.items.map((page) => page.id),
    [102],
  );
  assert.equal(fake.requests[2]!.query["filter[id]"], "102");
  assert.equal(byPage.total, 1);
});

test("nameLike escapes backslash, percent and underscore and wraps the text in wildcards", async () => {
  const { fake, client } = harness();
  await client.listPages({ offset: 0, nameLike: "50%_off\\now's" });
  assert.equal(
    fake.requests[0]!.query["filter[name:like]"],
    "%50\\%\\_off\\\\now's%",
  );
});

test("a search for percent or underscore matches only the literal text", async () => {
  const { client } = harness({
    pages: [
      { id: 1, book_id: 1, name: "100% done" },
      { id: 2, book_id: 1, name: "1000 done" },
      { id: 3, book_id: 1, name: "a_b" },
      { id: 4, book_id: 1, name: "axb" },
    ],
    books: [{ id: 1 }],
    chapters: [],
  });
  const percent = await client.listPages({ offset: 0, nameLike: "0% d" });
  assert.deepEqual(
    percent.items.map((page) => page.id),
    [1],
  );
  const underscore = await client.listPages({ offset: 0, nameLike: "a_b" });
  assert.deepEqual(
    underscore.items.map((page) => page.id),
    [3],
  );
});

test("a list item of the wrong shape or a bad envelope is BAD_RESPONSE", async () => {
  const bad = harness();
  bad.fake.failNext({
    status: 200,
    body: JSON.stringify({ data: [{ id: "x" }], total: 1 }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(
    await codeOf(bad.client.listPages({ offset: 0 })),
    "BAD_RESPONSE",
  );

  const envelope = harness();
  envelope.fake.failNext({
    status: 200,
    body: JSON.stringify({ items: [] }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(await codeOf(envelope.client.listBooks(0)), "BAD_RESPONSE");
});

test("a 404 on a list is BAD_RESPONSE, not an empty list", async () => {
  const { fake, client } = harness();
  fake.failNext({ status: 404 });
  assert.equal(await codeOf(client.listPages({ offset: 0 })), "BAD_RESPONSE");
  fake.failNext({ status: 404 });
  assert.equal(await codeOf(client.listChapters(0)), "BAD_RESPONSE");
});

test("a 404 on listBooks is NOT_A_BOOKSTACK_SITE (the probe-route rule), not BAD_RESPONSE", async () => {
  const { fake, client } = harness();
  fake.failNext({ status: 404 });
  assert.equal(await codeOf(client.listBooks(0)), "NOT_A_BOOKSTACK_SITE");
});

test("invalid offsets, ids and search text are CONFIG_INVALID and send nothing", async () => {
  const { fake, client } = harness();
  for (const call of [
    () => client.listBooks(-1),
    () => client.listChapters(1.5),
    () => client.listPages({ offset: Number.NaN }),
    () => client.listPages({ offset: 0, bookId: 0 }),
    () => client.listPages({ offset: 0, chapterId: -2 }),
    () => client.listPages({ offset: 0, pageId: 1.5 }),
    () => client.listPages({ offset: 0, nameLike: "" }),
    () => client.getPage(0),
    () => client.getBook(1.5),
    () => client.getChapter(-1),
  ]) {
    assert.equal(await codeOf(call()), "CONFIG_INVALID");
  }
  assert.equal(fake.requests.length, 0);
});

test("getPage reads one page; a missing or hidden page is null", async () => {
  const { fake, client } = harness();
  const page = await client.getPage(100);
  assert.ok(page !== null);
  assert.equal(page.id, 100);
  assert.equal(page.html, "<p>Body 100</p>");
  assert.deepEqual(page.tags, [{ name: "audience", value: "everyone" }]);
  assert.equal(fake.requests[0]!.path, "/api/pages/100");
  assert.equal(await client.getPage(9999), null);
  fake.state.pages[1]!.visible = false;
  assert.equal(await client.getPage(101), null);
});

test("getBook and getChapter read one item; missing is null", async () => {
  const { fake, client } = harness();
  assert.deepEqual(await client.getBook(1), {
    id: 1,
    name: "Handbook",
    slug: "handbook",
  });
  assert.deepEqual(await client.getChapter(10), {
    id: 10,
    bookId: 1,
    name: "Basics",
    slug: "basics",
  });
  assert.equal(fake.requests[0]!.path, "/api/books/1");
  assert.equal(fake.requests[1]!.path, "/api/chapters/10");
  assert.equal(await client.getBook(77), null);
  assert.equal(await client.getChapter(77), null);
});

test("a read that answers another item than asked is BAD_RESPONSE", async () => {
  const { fake, client } = harness();
  fake.state.pages[0]!.raw = { id: 555 };
  assert.equal(await codeOf(client.getPage(100)), "BAD_RESPONSE");
  fake.state.books[0]!.raw = { id: 556 };
  assert.equal(await codeOf(client.getBook(1)), "BAD_RESPONSE");
  fake.state.chapters[0]!.raw = { id: 557 };
  assert.equal(await codeOf(client.getChapter(10)), "BAD_RESPONSE");
});

test("probe asks for one book and checks the envelope", async () => {
  const { fake, client } = harness();
  await client.probe();
  assert.equal(fake.requests[0]!.path, "/api/books");
  assert.equal(fake.requests[0]!.query.count, "1");
  assert.equal(fake.requests[0]!.search.includes("count=1"), true);
});

test("probe fails with a fixed code for a non-BookStack site, a bad token and a bad envelope", async () => {
  assert.equal(
    await codeOf(harness({ notBookstack: "html" }).client.probe()),
    "NOT_A_BOOKSTACK_SITE",
  );
  assert.equal(
    await codeOf(harness({ notBookstack: "not-found" }).client.probe()),
    "NOT_A_BOOKSTACK_SITE",
  );
  const noAccess = harness({ apiAccess: false });
  assert.equal(await codeOf(noAccess.client.probe()), "NO_API_ACCESS");
  const envelope = harness();
  envelope.fake.failNext({
    status: 200,
    body: JSON.stringify({ hello: "world" }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(await codeOf(envelope.client.probe()), "BAD_RESPONSE");

  const wrong = harness();
  const client = createBookstackClient({
    fetch: wrong.fake.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: "wrong",
    sleep: async () => undefined,
  });
  assert.equal(await codeOf(client.probe()), "BAD_CREDENTIALS");
});

test("listChapters sends the book filter and listBooks and listChapters the escaped name filter", async () => {
  const { fake, client } = harness({
    books: [
      { id: 1, name: "100% Book" },
      { id: 2, name: "1000 Book" },
    ],
    chapters: [
      { id: 10, book_id: 1, name: "a_b" },
      { id: 11, book_id: 2, name: "axb" },
      { id: 12, book_id: 2, name: "it's" },
    ],
  });
  const byBook = await client.listChapters(0, { bookId: 2 });
  assert.deepEqual(
    byBook.items.map((chapter) => chapter.id),
    [11, 12],
  );
  assert.equal(fake.requests[0]!.query["filter[book_id]"], "2");
  assert.equal(fake.requests[0]!.query["filter[name:like]"], undefined);

  const books = await client.listBooks(0, { nameLike: "0% B" });
  assert.deepEqual(
    books.items.map((book) => book.id),
    [1],
  );
  assert.equal(fake.requests[1]!.query["filter[name:like]"], "%0\\% B%");

  const chapters = await client.listChapters(0, { nameLike: "a_b" });
  assert.deepEqual(
    chapters.items.map((chapter) => chapter.id),
    [10],
  );
  assert.equal(fake.requests[2]!.query["filter[name:like]"], "%a\\_b%");
  const quote = await client.listChapters(0, { nameLike: "it's" });
  assert.deepEqual(
    quote.items.map((chapter) => chapter.id),
    [12],
  );
});

test("an empty name filter or a bad book id on listBooks and listChapters is CONFIG_INVALID and sends nothing", async () => {
  const { fake, client } = harness();
  assert.equal(
    await codeOf(client.listBooks(0, { nameLike: "" })),
    "CONFIG_INVALID",
  );
  assert.equal(
    await codeOf(client.listChapters(0, { nameLike: "" })),
    "CONFIG_INVALID",
  );
  assert.equal(
    await codeOf(client.listChapters(0, { bookId: 0 })),
    "CONFIG_INVALID",
  );
  assert.equal(fake.requests.length, 0);
});
