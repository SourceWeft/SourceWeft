import assert from "node:assert/strict";
import test from "node:test";
import {
  connectorSelectionBrowseResultSchema,
  connectorSelectionDescribeResultSchema,
  connectorSelectionSearchResultSchema,
} from "@sourceweft/contracts";
import { BookstackAdapterError } from "../src/adapter-error";
import { createBookstackClient, type BookstackClient } from "../src/client";
import { BookstackError } from "../src/errors";
import { ACTION_DEADLINE_MS, MAX_BROWSE_ENTRIES } from "../src/limits";
import {
  browseSelection,
  describeSelection,
  searchSelection,
  type SelectionContext,
} from "../src/selection";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBook,
  type FakeBookstack,
  type FakeChapter,
  type FakePage,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";

type State = { books: FakeBook[]; chapters: FakeChapter[]; pages: FakePage[] };

type Harness = {
  fake: FakeBookstack;
  client: BookstackClient;
  context: (
    request: Record<string, unknown>,
    extra?: Partial<SelectionContext>,
  ) => SelectionContext;
};

function harness(state: State = sampleState()): Harness {
  const fake = createFakeBookstack({ siteBase: SITE, ...state });
  const client = createBookstackClient({
    fetch: fake.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: DEFAULT_TOKEN_SECRET,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  return {
    fake,
    client,
    context: (request, extra) => ({ client, request, ...extra }),
  };
}

const range = (count: number, from = 1): number[] =>
  Array.from({ length: count }, (_, i) => from + i);

const idsOf = (entries: Array<{ id: string }>): string[] =>
  entries.map((entry) => entry.id);

async function invalid(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackAdapterError, String(error));
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "BOOKSTACK_INVALID_REQUEST");
    return;
  }
  assert.fail("expected an invalid request");
}

async function configInvalid(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    assert.equal(error.code, "CONFIG_INVALID");
    return;
  }
  assert.fail("expected CONFIG_INVALID");
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

function assertNoToken(value: unknown): void {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(DEFAULT_TOKEN_ID));
  assert.ok(!text.includes(DEFAULT_TOKEN_SECRET));
}

// ---------------------------------------------------------------- browse

test("browse lists the books at the root, as containers that can be selected", async () => {
  const { fake, context } = harness();
  const result = await browseSelection(context({}));
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.equal(result.container, null);
  assert.deepEqual(result.breadcrumbs, []);
  assert.deepEqual(
    result.entries.map((e) => [e.id, e.kind, e.name]),
    [
      ["book:1", "book", "Handbook"],
      ["book:2", "book", "Runbook"],
    ],
  );
  for (const entry of result.entries) {
    assert.equal(entry.selectable, true);
    assert.equal(entry.expandable, true);
    assert.equal(entry.disabledReason, null);
  }
  assert.equal(result.hasMore, false);
  assert.equal(result.cursor, "");
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0]!.path, "/api/books");
  assertNoToken(result);
});

test("browse treats a null, absent or empty-cursor root the same", async () => {
  const { context } = harness();
  for (const request of [
    {},
    { containerId: null },
    { containerId: null, cursor: "" },
  ]) {
    const result = await browseSelection(context(request));
    assert.equal(result.entries.length, 2);
  }
});

test("a book without a name is listed as Untitled", async () => {
  const { context } = harness({
    books: [{ id: 5, name: "" }],
    chapters: [],
    pages: [],
  });
  const result = await browseSelection(context({}));
  assert.equal(result.entries[0]!.name, "Untitled");
});

test("browse continues a long book list through an offset cursor", async () => {
  const { context } = harness({
    books: range(MAX_BROWSE_ENTRIES + 3).map((id) => ({ id })),
    chapters: [],
    pages: [],
  });
  const first = await browseSelection(context({}));
  assert.equal(first.entries.length, MAX_BROWSE_ENTRIES);
  assert.equal(first.hasMore, true);
  assert.ok(first.cursor.length > 0);
  const second = await browseSelection(context({ cursor: first.cursor }));
  assert.deepEqual(idsOf(second.entries), ["book:501", "book:502", "book:503"]);
  assert.equal(second.hasMore, false);
  assert.equal(second.cursor, "");
});

test("browse of a book lists its chapters, then its pages that are directly in the book", async () => {
  const { fake, context } = harness();
  const result = await browseSelection(context({ containerId: "book:1" }));
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.deepEqual(result.container, {
    id: "book:1",
    kind: "book",
    name: "Handbook",
    detail: null,
  });
  assert.deepEqual(result.breadcrumbs, []);
  // The chapter's pages and the draft are not listed; the direct page is.
  assert.deepEqual(
    result.entries.map((e) => [e.id, e.kind, e.name, e.expandable]),
    [
      ["chapter:10", "chapter", "Basics", true],
      ["page:102", "page", "Overview", false],
    ],
  );
  const page = result.entries[1]!;
  assert.equal(page.selectable, true);
  assert.equal(page.modifiedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(result.hasMore, false);
  assert.ok(fake.requests.every((r) => r.method === "GET"));
});

test("browse of a chapter lists its pages, never a draft, with the book as its breadcrumb", async () => {
  const state = sampleState();
  state.pages.push({
    id: 105,
    book_id: 1,
    chapter_id: 10,
    name: "Draft in chapter",
    draft: true,
  });
  const { context } = harness(state);
  const result = await browseSelection(context({ containerId: "chapter:10" }));
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.deepEqual(result.container, {
    id: "chapter:10",
    kind: "chapter",
    name: "Basics",
    detail: null,
  });
  assert.deepEqual(result.breadcrumbs, [{ id: "book:1", name: "Handbook" }]);
  assert.deepEqual(idsOf(result.entries), ["page:100", "page:101"]);
  assert.ok(result.entries.every((e) => !e.expandable && e.selectable));
});

test("a book lists only its own chapters", async () => {
  const state = sampleState();
  state.chapters.push({ id: 20, book_id: 2, name: "Other" });
  const { context } = harness(state);
  const one = await browseSelection(context({ containerId: "book:1" }));
  assert.deepEqual(idsOf(one.entries), ["chapter:10", "page:102"]);
  const two = await browseSelection(context({ containerId: "book:2" }));
  assert.deepEqual(idsOf(two.entries), ["chapter:20", "page:103"]);
});

test("a book that fills the first result with chapters continues with its pages", async () => {
  const state: State = {
    books: [{ id: 1, name: "Big" }],
    chapters: range(MAX_BROWSE_ENTRIES - 1).map((id) => ({
      id,
      book_id: 1,
    })),
    pages: range(10).map((n) => ({ id: 1000 + n, book_id: 1 })),
  };
  const { context } = harness(state);
  const first = await browseSelection(context({ containerId: "book:1" }));
  assert.equal(first.entries.length, MAX_BROWSE_ENTRIES);
  assert.equal(first.entries.at(-1)!.id, "page:1001");
  assert.equal(first.hasMore, true);
  const second = await browseSelection(
    context({ containerId: "book:1", cursor: first.cursor }),
  );
  assert.deepEqual(
    idsOf(second.entries),
    range(9, 1002).map((id) => `page:${id}`),
  );
  assert.equal(second.hasMore, false);
});

test("a book whose chapters fill a whole result continues straight into its pages", async () => {
  const state: State = {
    books: [{ id: 1, name: "Big" }],
    chapters: range(MAX_BROWSE_ENTRIES).map((id) => ({ id, book_id: 1 })),
    pages: [{ id: 2000, book_id: 1 }],
  };
  const { context } = harness(state);
  const first = await browseSelection(context({ containerId: "book:1" }));
  assert.equal(first.entries.length, MAX_BROWSE_ENTRIES);
  assert.ok(first.entries.every((e) => e.kind === "chapter"));
  assert.equal(first.hasMore, true);
  const second = await browseSelection(
    context({ containerId: "book:1", cursor: first.cursor }),
  );
  assert.deepEqual(idsOf(second.entries), ["page:2000"]);
  assert.equal(second.hasMore, false);
});

test("a book with many pages in chapters still finds its direct pages", async () => {
  const state: State = {
    books: [{ id: 1, name: "Big" }],
    chapters: [{ id: 1, book_id: 1 }],
    pages: [
      ...range(700).map((n) => ({ id: n, book_id: 1, chapter_id: 1 })),
      { id: 5000, book_id: 1 },
      { id: 5001, book_id: 1, draft: true },
      { id: 5002, book_id: 1 },
    ],
  };
  const { context } = harness(state);
  const result = await browseSelection(context({ containerId: "book:1" }));
  assert.deepEqual(idsOf(result.entries), [
    "chapter:1",
    "page:5000",
    "page:5002",
  ]);
  assert.equal(result.hasMore, false);
});

test("a chapter with more pages than one result continues through its cursor", async () => {
  const state: State = {
    books: [{ id: 1 }],
    chapters: [{ id: 9, book_id: 1 }],
    pages: range(MAX_BROWSE_ENTRIES + 2).map((id) => ({
      id,
      book_id: 1,
      chapter_id: 9,
    })),
  };
  const { context } = harness(state);
  const first = await browseSelection(context({ containerId: "chapter:9" }));
  assert.equal(first.entries.length, MAX_BROWSE_ENTRIES);
  assert.equal(first.hasMore, true);
  const second = await browseSelection(
    context({ containerId: "chapter:9", cursor: first.cursor }),
  );
  assert.deepEqual(idsOf(second.entries), ["page:501", "page:502"]);
  assert.equal(second.hasMore, false);
  assert.equal(second.cursor, "");
});

test("a list that promises more than it serves does not loop the caller", async () => {
  const { fake, context } = harness();
  fake.failNext({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: [], total: 99 }),
  });
  const result = await browseSelection(context({}));
  assert.deepEqual(result.entries, []);
  assert.equal(result.hasMore, false);
});

test("only a book id or a chapter id can be opened; the adapter checks it itself", async () => {
  const { fake, context } = harness();
  for (const containerId of [
    "page:100",
    "page:1",
    "garbage",
    "",
    " book:1",
    "book:1 ",
    "book:0",
    "book:012",
    "book:12345678901",
    "chapter:-1",
    "shelf:1",
    "type:post",
    "book:",
    "BOOK:1",
    5,
    true,
    {},
    ["book:1"],
  ]) {
    await configInvalid(browseSelection(context({ containerId })));
  }
  assert.equal(fake.requests.length, 0);
});

test("a container that does not exist is an invalid request", async () => {
  const { context } = harness();
  await invalid(browseSelection(context({ containerId: "book:999" })));
  await invalid(browseSelection(context({ containerId: "chapter:999" })));
});

test("browse rejects a cursor it cannot honour", async () => {
  const { context } = harness();
  for (const request of [
    { cursor: 5 },
    { cursor: "not a cursor" },
    { cursor: "x".repeat(4097) },
    { cursor: Buffer.from('{"o":-1}').toString("base64url") },
    { cursor: Buffer.from('{"o":1.5}').toString("base64url") },
    { cursor: Buffer.from('{"o":1,"x":1}').toString("base64url") },
    { cursor: Buffer.from('{"p":1}').toString("base64url") },
    { cursor: Buffer.from('{"o":"1"}').toString("base64url") },
    { cursor: Buffer.from('{"o":100000000}').toString("base64url") },
    // A book cursor needs a phase of 0 or 1.
    {
      containerId: "book:1",
      cursor: Buffer.from('{"s":2,"o":0}').toString("base64url"),
    },
    {
      containerId: "book:1",
      cursor: Buffer.from('{"o":0}').toString("base64url"),
    },
  ]) {
    await invalid(browseSelection(context(request)));
  }
});

test("a site that ignores a filter cannot widen what a container lists", async () => {
  const { fake, context } = harness();
  // The pages of another book, served as if they were chapter 10's.
  const foreign = {
    id: 103,
    book_id: 2,
    chapter_id: 0,
    name: "Elsewhere",
    slug: "elsewhere",
    draft: false,
    template: false,
    created_at: "2026-01-01T00:00:00.000000Z",
    updated_at: "2026-01-01T00:00:00.000000Z",
  };
  fake.failNext(
    {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: [foreign], total: 1 }),
    },
    1,
    (request) => request.path === "/api/pages",
  );
  assert.equal(
    await codeOf(browseSelection(context({ containerId: "chapter:10" }))),
    "BAD_RESPONSE",
  );
  const chapterOfAnotherBook = {
    id: 11,
    book_id: 2,
    name: "Other",
    slug: "other",
    created_at: "2026-01-01T00:00:00.000000Z",
    updated_at: "2026-01-01T00:00:00.000000Z",
  };
  fake.failNext(
    {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: [chapterOfAnotherBook], total: 1 }),
    },
    1,
    (request) => request.path === "/api/chapters",
  );
  assert.equal(
    await codeOf(browseSelection(context({ containerId: "book:1" }))),
    "BAD_RESPONSE",
  );
});

// ---------------------------------------------------------------- search

test("search finds books, chapters and pages by name and qualifies every id", async () => {
  const state = sampleState();
  state.books[0]!.name = "Setup Guide";
  state.chapters[0]!.name = "Initial setup";
  const { fake, context } = harness(state);
  const result = await searchSelection(context({ query: "setup" }));
  assert.deepEqual(connectorSelectionSearchResultSchema.parse(result), result);
  assert.deepEqual(
    result.entries.map((e) => [e.id, e.kind, e.name, e.expandable]),
    [
      ["book:1", "book", "Setup Guide", true],
      ["chapter:10", "chapter", "Initial setup", true],
      ["page:101", "page", "Setup", false],
    ],
  );
  assert.ok(result.entries.every((e) => e.selectable));
  assert.equal(result.hasMore, false);
  assert.equal(result.cursor, "");
  // One request per kind.
  assert.deepEqual(
    fake.requests.map((r) => r.path),
    ["/api/books", "/api/chapters", "/api/pages"],
  );
  for (const request of fake.requests) {
    assert.equal(request.query["filter[name:like]"], "%setup%");
  }
  assertNoToken(result);
});

test("search never lists a draft page", async () => {
  const { context } = harness();
  const result = await searchSelection(context({ query: "Unfinished" }));
  assert.deepEqual(result.entries, []);
});

test("search text with percent, underscore, backslash and quotes matches only itself", async () => {
  const names = ["100% done", "1000 done", "a_b", "axb", "c\\d", "cxd", "it's"];
  const state: State = {
    books: names.map((name, i) => ({ id: i + 1, name: `B ${name}` })),
    chapters: names.map((name, i) => ({
      id: i + 1,
      book_id: 1,
      name: `C ${name}`,
    })),
    pages: names.map((name, i) => ({
      id: i + 1,
      book_id: 1,
      name: `P ${name}`,
    })),
  };
  const { context } = harness(state);
  const expectOnly = async (query: string, index: number) => {
    const result = await searchSelection(context({ query }));
    assert.deepEqual(
      idsOf(result.entries),
      [`book:${index}`, `chapter:${index}`, `page:${index}`],
      query,
    );
  };
  await expectOnly("0% d", 1);
  await expectOnly("a_b", 3);
  await expectOnly("c\\d", 5);
  await expectOnly("it's", 7);
  // Only wildcard characters match nothing that does not contain them.
  for (const query of ["%", "_", "\\", "%%", "\\%"]) {
    const result = await searchSelection(context({ query }));
    for (const entry of result.entries) {
      assert.ok(
        entry.name.includes(query),
        `${JSON.stringify(query)} matched ${entry.name}`,
      );
    }
  }
  const wide = await searchSelection(context({ query: "%" }));
  assert.deepEqual(idsOf(wide.entries), ["book:1", "chapter:1", "page:1"]);
});

test("search returns at most the first 100 matches of each kind", async () => {
  const { context } = harness({
    books: range(150).map((id) => ({ id, name: `Match ${id}` })),
    chapters: [],
    pages: range(120).map((id) => ({ id, book_id: 1, name: `Match ${id}` })),
  });
  const result = await searchSelection(context({ query: "Match" }));
  const books = result.entries.filter((e) => e.kind === "book");
  const pages = result.entries.filter((e) => e.kind === "page");
  assert.equal(books.length, 100);
  assert.equal(books[0]!.id, "book:1");
  assert.equal(books.at(-1)!.id, "book:100");
  assert.equal(pages.length, 100);
  assert.equal(result.hasMore, false);
});

test("search rejects a bad query or any cursor", async () => {
  const { fake, context } = harness();
  for (const request of [
    {},
    { query: 5 },
    { query: "" },
    { query: "   " },
    { query: "x".repeat(201) },
    { query: "ok", cursor: 5 },
    { query: "ok", cursor: "abc" },
  ]) {
    await invalid(searchSelection(context(request)));
  }
  assert.equal(fake.requests.length, 0);
  const empty = await searchSelection(
    context({ query: "nothing matches this", cursor: "" }),
  );
  assert.deepEqual(empty.entries, []);
});

// -------------------------------------------------------------- describe

test("describe maps kind-qualified ids to names, in order, and omits unknown ids", async () => {
  const { fake, context } = harness();
  const result = await describeSelection(
    context({
      ids: [
        "page:102",
        "chapter:10",
        "book:999",
        "book:2",
        "page:100",
        "page:104",
      ],
    }),
  );
  assert.deepEqual(
    connectorSelectionDescribeResultSchema.parse(result),
    result,
  );
  assert.deepEqual(
    result.items.map((i) => [i.id, i.kind, i.name, i.exists]),
    [
      ["page:102", "page", "Overview", true],
      ["chapter:10", "chapter", "Basics", true],
      ["book:2", "book", "Runbook", true],
      ["page:100", "page", "Intro", true],
    ],
  );
  assert.ok(fake.requests.every((r) => r.method === "GET"));
  // A page is described from the list, never by reading its body.
  assert.ok(fake.requests.every((r) => !/^\/api\/pages\/\d+$/.test(r.path)));
  assertNoToken(result);
});

test("describe answers a repeated id once and never mixes up two kinds with one number", async () => {
  const { context } = harness();
  const result = await describeSelection(
    context({ ids: ["book:1", "chapter:1", "page:1", "book:1"] }),
  );
  assert.deepEqual(
    result.items.map((i) => [i.id, i.name]),
    [["book:1", "Handbook"]],
  );
});

test("describe rejects ids it cannot honour", async () => {
  const { fake, context } = harness();
  for (const ids of [
    undefined,
    "book:1",
    [],
    ["type:post"],
    ["book:0"],
    ["book:012"],
    ["shelf:1"],
    ["1"],
    [5],
    ["book:1", null],
    range(101).map((id) => `book:${id}`),
  ]) {
    await invalid(describeSelection(context({ ids })));
  }
  assert.equal(fake.requests.length, 0);
});

// ------------------------------------------------------------- deadline

test("browse, search and describe stop at the action deadline (injected clock)", async () => {
  const state = sampleState();
  for (const run of [
    (h: Harness, now: () => number) =>
      browseSelection(h.context({ containerId: "book:1" }, { now })),
    (h: Harness, now: () => number) =>
      searchSelection(h.context({ query: "e" }, { now })),
    (h: Harness, now: () => number) =>
      describeSelection(
        h.context({ ids: ["book:1", "book:2", "chapter:10"] }, { now }),
      ),
  ]) {
    const h = harness(state);
    let clock = 0;
    // Every look at the clock costs 40 s: the second request would start late.
    const now = () => {
      clock += ACTION_DEADLINE_MS * (2 / 3);
      return clock;
    };
    assert.equal(await codeOf(run(h, now)), "SITE_UNREACHABLE");
    assert.ok(h.fake.requests.length <= 2);
  }
});

test("a lowered deadline is honoured and a fast action is unaffected", async () => {
  const h = harness();
  let clock = 0;
  const now = () => clock;
  const result = await browseSelection(h.context({}, { now, deadlineMs: 10 }));
  assert.equal(result.entries.length, 2);
  h.fake.onBeforeRequest(() => {
    clock += 50;
  });
  assert.equal(
    await codeOf(
      browseSelection(
        h.context({ containerId: "book:1" }, { now, deadlineMs: 10 }),
      ),
    ),
    "SITE_UNREACHABLE",
  );
});

// ------------------------------------------- describe: cost of a full chunk

const listRequests = (fake: FakeBookstack, path: string) =>
  fake.requests.filter((r) => r.path === path);

function bigSite(): State {
  return {
    books: range(300).map((id) => ({ id, name: `Book ${id}` })),
    chapters: range(300).map((id) => ({
      id,
      book_id: 1,
      name: `Chapter ${id}`,
    })),
    pages: range(1000).map((id) => ({
      id,
      book_id: 1,
      name: `Page ${id}`,
      draft: id % 50 === 0,
    })),
  };
}

test("describe of 100 page ids walks the page list instead of asking per id", async () => {
  const h = harness(bigSite());
  // 100 distinct ids spread over the whole list, none a draft; plus unknown.
  const wanted = range(100).map((i) => i * 10 + 1);
  const result = await describeSelection(
    h.context({ ids: [...wanted.slice(0, 99), 5000].map((n) => `page:${n}`) }),
  );
  assert.ok(listRequests(h.fake, "/api/pages").length <= 3);
  assert.equal(
    h.fake.requests.length,
    listRequests(h.fake, "/api/pages").length,
  );
  assert.deepEqual(
    result.items.map((i) => i.id),
    wanted.slice(0, 99).map((n) => `page:${n}`),
  );
  assert.ok(result.items.every((i) => i.name === `Page ${i.id.slice(5)}`));
  assert.ok(h.fake.requests.every((r) => !/^\/api\/pages\/\d+$/.test(r.path)));
});

test("describe by walking the pages omits drafts and unknown ids and keeps request order", async () => {
  const h = harness(bigSite());
  const ids = [900, 50, 7, 100, 3, 2000, ...range(20, 201)].map(
    (n) => `page:${n}`,
  );
  const result = await describeSelection(h.context({ ids }));
  // 900, 50 and 100 are drafts, 2000 does not exist.
  const expected = ids.filter(
    (id) => !["page:900", "page:50", "page:100", "page:2000"].includes(id),
  );
  assert.deepEqual(
    result.items.map((i) => i.id),
    expected,
  );
});

test("describe of 100 book ids and of 100 chapter ids costs at most two list requests each", async () => {
  const h = harness(bigSite());
  const bookIds = [...range(99, 1).map((n) => `book:${n * 3}`), "book:9999"];
  const books = await describeSelection(h.context({ ids: bookIds }));
  assert.ok(listRequests(h.fake, "/api/books").length <= 2);
  assert.equal(
    h.fake.requests.length,
    listRequests(h.fake, "/api/books").length,
  );
  assert.equal(books.items.length, 99);
  assert.ok(books.items.every((i) => i.kind === "book"));
  assert.ok(!books.items.some((i) => i.id === "book:9999"));

  const h2 = harness(bigSite());
  const chapterIds = range(100, 150).map((n) => `chapter:${n}`);
  const chapters = await describeSelection(h2.context({ ids: chapterIds }));
  assert.ok(listRequests(h2.fake, "/api/chapters").length <= 2);
  assert.equal(
    h2.fake.requests.length,
    listRequests(h2.fake, "/api/chapters").length,
  );
  assert.equal(chapters.items.length, 100);
  assert.equal(chapters.items[0]!.name, "Chapter 150");
});

test("describe of a few page ids still looks each up by id", async () => {
  const h = harness(bigSite());
  const result = await describeSelection(
    h.context({ ids: ["page:5", "page:6", "page:7", "page:7777", "page:50"] }),
  );
  assert.deepEqual(
    result.items.map((i) => i.id),
    ["page:5", "page:6", "page:7"],
  );
  const pageRequests = listRequests(h.fake, "/api/pages");
  assert.equal(pageRequests.length, 5);
  assert.deepEqual(
    pageRequests.map((r) => r.query["filter[id]"]),
    ["5", "6", "7", "7777", "50"],
  );
});

test("describe stops reading a list as soon as every id is found or the highest id is passed", async () => {
  const h = harness(bigSite());
  // All 21 wanted ids sit in the first rows: one request is enough.
  await describeSelection(
    h.context({ ids: range(21).map((n) => `page:${n}`) }),
  );
  assert.equal(listRequests(h.fake, "/api/pages").length, 1);
  // A list that is exhausted ends the walk: unknown ids above every row.
  const h2 = harness(bigSite());
  const result = await describeSelection(
    h2.context({ ids: range(21, 5000).map((n) => `page:${n}`) }),
  );
  assert.deepEqual(result.items, []);
  assert.ok(listRequests(h2.fake, "/api/pages").length <= 2);
});

test("describe by walking a list that serves nothing more does not loop", async () => {
  const h = harness(bigSite());
  h.fake.failNext(
    {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: [], total: 5000 }),
    },
    1,
    (request) => request.path === "/api/books",
  );
  const result = await describeSelection(h.context({ ids: ["book:1"] }));
  assert.deepEqual(result.items, []);
  assert.equal(listRequests(h.fake, "/api/books").length, 1);
});

test("a full chunk of 100 mixed ids completes well within the deadline under the real request gap", async () => {
  const fake = createFakeBookstack({ siteBase: SITE, ...bigSite() });
  let clock = 1_000_000;
  const client = createBookstackClient({
    fetch: fake.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: DEFAULT_TOKEN_SECRET,
    now: () => clock,
    // The default 400 ms gap stays: only the waiting itself is simulated.
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const ids = [
    ...range(34, 10).map((n) => `book:${n}`),
    ...range(33, 10).map((n) => `chapter:${n}`),
    ...range(33, 101).map((n) => `page:${n}`),
  ];
  const started = clock;
  const result = await describeSelection({
    client,
    request: { ids },
    now: () => clock,
  });
  assert.equal(result.items.length, 100);
  assert.ok(clock - started < ACTION_DEADLINE_MS / 4, String(clock - started));
});

test("search takes its first 100 matches among the pages that are not drafts", async () => {
  const pages: FakePage[] = [
    ...range(30).map((id) => ({
      id,
      book_id: 1,
      name: `Match ${id}`,
      draft: true,
    })),
    ...range(120, 31).map((id) => ({ id, book_id: 1, name: `Match ${id}` })),
  ];
  const { context } = harness({ books: [{ id: 1 }], chapters: [], pages });
  const result = await searchSelection(context({ query: "Match" }));
  const found = result.entries.filter((e) => e.kind === "page");
  assert.equal(found.length, 100);
  assert.equal(found[0]!.id, "page:31");
  assert.equal(found.at(-1)!.id, "page:130");
});
