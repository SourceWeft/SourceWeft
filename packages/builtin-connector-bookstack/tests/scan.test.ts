import assert from "node:assert/strict";
import test from "node:test";
import {
  createBookstackClient,
  type BookstackClient,
  type ClientLimits,
} from "../src/client";
import { BookstackError, type BookstackErrorCode } from "../src/errors";
import { MAX_SCAN_RESTARTS, PAGE_SIZE } from "../src/limits";
import {
  scanSite,
  SCAN_NARROW_WARNING,
  SCAN_UNSTABLE_WARNING,
  type ScanLimits,
} from "../src/scan";
import type { SelectionItem } from "../src/selection-scope";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
  type FakeBook,
  type FakeBookstackOptions,
  type FakePage,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";

type RunOptions = {
  items?: SelectionItem[];
  limits?: Partial<ScanLimits>;
  now?: () => number;
  signal?: AbortSignal;
};

type Harness = {
  fake: FakeBookstack;
  client: BookstackClient;
  run: (opts?: RunOptions) => ReturnType<typeof scanSite>;
};

function harness(
  state: Partial<FakeBookstackOptions> = sampleState(),
  clientLimits: Partial<ClientLimits> = {},
  wrap?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch,
): Harness {
  const fake = createFakeBookstack({ siteBase: SITE, ...state });
  const client = createBookstackClient({
    fetch: wrap ? wrap(fake.fetch) : fake.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: DEFAULT_TOKEN_SECRET,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0, ...clientLimits },
  });
  return {
    fake,
    client,
    run: (opts = {}) =>
      scanSite({
        client,
        items: opts.items ?? [],
        siteBase: SITE,
        ...(opts.limits ? { limits: opts.limits } : {}),
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      }),
  };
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

const ids = (page: { items: { externalId: string }[] }): string[] =>
  page.items.map((item) => item.externalId);

const pageIds = (...numbers: number[]): string[] =>
  numbers.map((n) => `bookstack:page:${n}`);

function manyPages(count: number, from = 1000, bookId = 1): FakePage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: from + i,
    book_id: bookId,
    name: `Page ${from + i}`,
    slug: `page-${from + i}`,
  }));
}

const listRequests = (fake: FakeBookstack, route: string) =>
  fake.requests.filter((r) => r.path === `/api/${route}`);

function assertIncomplete(
  page: Awaited<ReturnType<typeof scanSite>>,
  warning = SCAN_NARROW_WARNING,
): void {
  assert.deepEqual(page.items, []);
  // `complete: true` so the run succeeds (the orchestrator fails a run whose
  // last page is not complete); `reconcileMissing: false` so nothing is
  // archived.
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, false);
  assert.equal(page.checkpoint, null);
  assert.deepEqual(page.warnings, [warning]);
}

test("an empty selection lists every visible non-draft page across books, once", async () => {
  const { fake, run } = harness();
  const page = await run();
  assert.deepEqual(ids(page), pageIds(100, 101, 102, 103));
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.checkpoint, null);
  assert.deepEqual(page.warnings, []);
  assert.equal(listRequests(fake, "books").length, 1);
  assert.equal(listRequests(fake, "chapters").length, 1);
  const pages = listRequests(fake, "pages");
  assert.equal(pages.length, 1);
  assert.deepEqual(Object.keys(pages[0]!.query).sort(), [
    "count",
    "offset",
    "sort",
  ]);
});

test("an item carries the page's identity, the book's own slug and no token", async () => {
  const { run } = harness();
  const page = await run();
  const intro = page.items[0]!;
  assert.equal(intro.externalId, "bookstack:page:100");
  assert.equal(
    intro.externalUri,
    "https://docs.example/books/handbook/page/intro",
  );
  assert.equal(intro.title, "Intro");
  assert.equal(intro.mimeType, "text/markdown");
  assert.equal(intro.metadata.bookName, "Handbook");
  assert.equal(intro.metadata.chapterName, "Basics");
  assert.equal(intro.metadata.siteHost, "docs.example");
  const text = JSON.stringify(page);
  assert.ok(!text.includes(DEFAULT_TOKEN_ID));
  assert.ok(!text.includes(DEFAULT_TOKEN_SECRET));
});

test("drafts are absent whether or not the site lists them", async () => {
  for (const listDrafts of [true, false]) {
    const { run } = harness({ ...sampleState(), listDrafts });
    assert.deepEqual(
      ids(await run()),
      pageIds(100, 101, 102, 103),
      String(listDrafts),
    );
  }
});

test("book:<id> lists only that book with filter[book_id]", async () => {
  const { fake, run } = harness();
  const page = await run({ items: [{ id: "book:2", kind: "book" }] });
  assert.deepEqual(ids(page), pageIds(103));
  const pages = listRequests(fake, "pages");
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.query["filter[book_id]"], "2");
  const first = await run({ items: [{ id: "book:1", kind: "book" }] });
  assert.deepEqual(ids(first), pageIds(100, 101, 102));
});

test("chapter:<id> lists only that chapter with filter[chapter_id]", async () => {
  const { fake, run } = harness();
  const page = await run({ items: [{ id: "chapter:10", kind: "chapter" }] });
  assert.deepEqual(ids(page), pageIds(100, 101));
  const pages = listRequests(fake, "pages");
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.query["filter[chapter_id]"], "10");
});

test("page:<id> is one request with filter[id]; every selected page is one request", async () => {
  const { fake, run } = harness();
  const page = await run({
    items: [
      { id: "page:103", kind: "page" },
      { id: "page:102", kind: "page" },
    ],
  });
  assert.deepEqual(ids(page), pageIds(102, 103));
  const pages = listRequests(fake, "pages");
  assert.deepEqual(
    pages.map((r) => r.query["filter[id]"]),
    ["102", "103"],
  );
});

test("a selected draft page is never emitted", async () => {
  const { run } = harness();
  const page = await run({ items: [{ id: "page:104", kind: "page" }] });
  assert.deepEqual(page.items, []);
  assert.equal(page.reconcileMissing, true);
});

test("a selected page, book or chapter that does not exist yields nothing, not an error", async () => {
  const { run } = harness();
  const page = await run({
    items: [
      { id: "page:9999", kind: "page" },
      { id: "book:9999", kind: "book" },
      { id: "chapter:9999", kind: "chapter" },
      { id: "page:100", kind: "page" },
    ],
  });
  assert.deepEqual(ids(page), pageIds(100));
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
});

test("a page reached through a book, a chapter and its own id is emitted once and not requested again", async () => {
  const { fake, run } = harness();
  const page = await run({
    items: [
      { id: "book:1", kind: "book" },
      { id: "chapter:10", kind: "chapter" },
      { id: "page:100", kind: "page" },
      { id: "page:103", kind: "page" },
    ],
  });
  assert.deepEqual(ids(page), pageIds(100, 101, 102, 103));
  // book:1, chapter:10 and page:103 are listed; page:100 was already seen.
  assert.deepEqual(
    listRequests(fake, "pages").map(
      (r) => Object.keys(r.query).filter((k) => k.startsWith("filter"))[0],
    ),
    ["filter[book_id]", "filter[chapter_id]", "filter[id]"],
  );
});

test("a selected page whose book is also selected is not counted twice against the cap", async () => {
  const { run } = harness();
  const page = await run({
    items: [
      { id: "book:1", kind: "book" },
      { id: "page:100", kind: "page" },
    ],
    limits: { MAX_ITEMS: 3 },
  });
  assert.deepEqual(ids(page), pageIds(100, 101, 102));
});

test("1,200 pages are listed in three requests of 500", async () => {
  const { fake, run } = harness({
    ...sampleState(),
    pages: manyPages(1_200),
  });
  const page = await run();
  assert.equal(page.items.length, 1_200);
  assert.equal(page.reconcileMissing, true);
  const pages = listRequests(fake, "pages");
  assert.deepEqual(
    pages.map((r) => [r.query.count, r.query.offset]),
    [
      [String(PAGE_SIZE), "0"],
      [String(PAGE_SIZE), "500"],
      [String(PAGE_SIZE), "1000"],
    ],
  );
  assert.equal(fake.requests.length, 5);
});

test("books and chapters are also read by offset until total", async () => {
  const books = Array.from({ length: 700 }, (_, i) => ({
    id: i + 1,
    name: `Book ${i + 1}`,
    slug: `book-${i + 1}`,
  }));
  const { fake, run } = harness({
    books,
    chapters: [],
    pages: [
      { id: 1, book_id: 1 },
      { id: 2, book_id: 700 },
    ],
  });
  const page = await run();
  assert.deepEqual(ids(page), pageIds(1, 2));
  assert.deepEqual(
    listRequests(fake, "books").map((r) => r.query.offset),
    ["0", "500"],
  );
});

test("a total that moves while a list is read restarts the list, then succeeds", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(1_200) });
  let grown = false;
  fake.onBeforeRequest((request, f) => {
    if (
      !grown &&
      request.path === "/api/pages" &&
      request.query.offset === "500"
    ) {
      grown = true;
      f.state.pages.push(...manyPages(1, 5_000));
    }
  });
  const page = await run();
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.items.length, 1_201);
  assert.ok(ids(page).includes("bookstack:page:5000"));
  // First attempt: offsets 0, 500, 1000 (a total of 1201 at the second);
  // second attempt: the same three offsets.
  assert.equal(listRequests(fake, "pages").length, 6);
});

test("a total that never settles ends incomplete after the allowed restarts", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(600) });
  let next = 9_000;
  fake.onBeforeRequest((request, f) => {
    if (request.path === "/api/pages" && request.query.offset === "500") {
      f.state.pages.push(...manyPages(1, next++));
    }
  });
  const page = await run();
  assertIncomplete(page, SCAN_UNSTABLE_WARNING);
  const firsts = listRequests(fake, "pages").filter(
    (r) => r.query.offset === "0",
  );
  assert.equal(firsts.length, MAX_SCAN_RESTARTS + 1);
});

test("a site that reports more pages than it delivers is unstable, never reconciled", async () => {
  const { run } = harness({}, {}, (inner) => async (url, init) => {
    const response = await inner(url, init);
    if (!String(url).includes("/api/pages")) return response;
    const body = (await response.json()) as { total: number };
    return new Response(JSON.stringify({ data: [], total: body.total + 3 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  assertIncomplete(await run(), SCAN_UNSTABLE_WARNING);
});

test("a page whose book is missing from the book list is BAD_RESPONSE", async () => {
  const { fake, run } = harness();
  let added = false;
  fake.onBeforeRequest((request, f) => {
    // A book appears (a permission changed) after the book list was read.
    if (request.path === "/api/pages" && !added) {
      added = true;
      f.state.books.push({ id: 3, name: "New", slug: "new" });
      f.state.pages.push({ id: 200, book_id: 3, slug: "late" });
    }
  });
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a page whose chapter is missing from the chapter list is BAD_RESPONSE", async () => {
  const { fake, run } = harness();
  let added = false;
  fake.onBeforeRequest((request, f) => {
    if (request.path === "/api/pages" && !added) {
      added = true;
      f.state.chapters.push({ id: 11, book_id: 1, slug: "late" });
      f.state.pages.push({ id: 200, book_id: 1, chapter_id: 11, slug: "late" });
    }
  });
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a page whose chapter belongs to another book is BAD_RESPONSE", async () => {
  const { run } = harness({
    ...sampleState(),
    chapters: [{ id: 10, book_id: 2, name: "Basics", slug: "basics" }],
  });
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a site that ignores a filter is BAD_RESPONSE, never out-of-scope pages", async () => {
  const stripFilters =
    (inner: typeof globalThis.fetch): typeof globalThis.fetch =>
    (url, init) => {
      const u = new URL(String(url));
      for (const name of [...u.searchParams.keys()]) {
        if (name.startsWith("filter[")) u.searchParams.delete(name);
      }
      return inner(u.toString(), init);
    };
  for (const items of [
    [{ id: "book:2", kind: "book" }],
    [{ id: "chapter:10", kind: "chapter" }],
    [{ id: "page:103", kind: "page" }],
  ]) {
    const { run } = harness(sampleState(), {}, stripFilters);
    assert.equal(await codeOf(run({ items })), "BAD_RESPONSE", items[0]!.id);
  }
});

test("a 500 in the middle of a list is BAD_RESPONSE", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(1_200) });
  fake.failNext({ status: 500 }, 5, (r) => r.query.offset === "500");
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a 404 in the middle of a list is BAD_RESPONSE", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(1_200) });
  fake.failNext({ status: 404 }, 1, (r) => r.query.offset === "500");
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

function manyBooks(count: number): FakeBook[] {
  return Array.from({ length: count }, (_, i) => ({
    id: 1 + i,
    name: `Book ${1 + i}`,
    slug: `book-${1 + i}`,
  }));
}

test("a 404 on a books list in the middle of a scan is BAD_RESPONSE, not NOT_A_BOOKSTACK_SITE", async () => {
  const { fake, run } = harness({
    books: manyBooks(1_200),
    chapters: [],
    pages: [{ id: 100, book_id: 1, slug: "p" }],
  });
  fake.failNext(
    { status: 404 },
    1,
    (r) => r.path === "/api/books" && r.query.offset === "500",
  );
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a non-JSON body on a books list in the middle of a scan is BAD_RESPONSE", async () => {
  const { fake, run } = harness({
    books: manyBooks(1_200),
    chapters: [],
    pages: [{ id: 100, book_id: 1, slug: "p" }],
  });
  fake.failNext(
    { status: 200, body: "<html>maintenance</html>" },
    1,
    (r) => r.path === "/api/books" && r.query.offset === "500",
  );
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a non-JSON body on the chapters list is BAD_RESPONSE (the site already answered once)", async () => {
  const { fake, run } = harness();
  fake.failNext(
    { status: 200, body: "<html>maintenance</html>" },
    1,
    (r) => r.path === "/api/chapters",
  );
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("the first request of a scan answering as a non-BookStack site is NOT_A_BOOKSTACK_SITE", async () => {
  for (const mode of ["html", "not-found"] as const) {
    const { run } = harness({ ...sampleState(), notBookstack: mode });
    assert.equal(await codeOf(run()), "NOT_A_BOOKSTACK_SITE", mode);
  }
});

test("a malformed list body is BAD_RESPONSE", async () => {
  const { fake, run } = harness();
  fake.failNext(
    { status: 200, body: JSON.stringify({ data: "no", total: 1 }) },
    1,
    (r) => r.path === "/api/pages",
  );
  assert.equal(await codeOf(run()), "BAD_RESPONSE");
});

test("a 401 or 403 in the middle of a scan propagates", async () => {
  const unauthorised = harness({ ...sampleState(), pages: manyPages(1_200) });
  unauthorised.fake.failNext(
    { status: 401 },
    1,
    (r) => r.query.offset === "500",
  );
  assert.equal(await codeOf(unauthorised.run()), "BAD_CREDENTIALS");
  const forbidden = harness({ ...sampleState(), pages: manyPages(1_200) });
  forbidden.fake.failNext({ status: 403 }, 1, (r) => r.query.offset === "500");
  assert.equal(await codeOf(forbidden.run()), "NO_API_ACCESS");
});

test("a 401 or 403 on a list after the first request is not remapped", async () => {
  // Only NOT_A_BOOKSTACK_SITE is remapped to BAD_RESPONSE after the first call.
  for (const route of ["books", "chapters", "pages"]) {
    for (const [status, code] of [
      [401, "BAD_CREDENTIALS"],
      [403, "NO_API_ACCESS"],
    ] as const) {
      const { fake, run } = harness({
        ...sampleState(),
        books: manyBooks(600),
        pages: manyPages(10),
      });
      fake.failNext(
        { status },
        1,
        (r) =>
          r.path === `/api/${route}` &&
          (route !== "books" || r.query.offset === "500"),
      );
      assert.equal(await codeOf(run()), code, `${route} ${status}`);
    }
  }
});

test("a hostile slug fails the scan with LINK_INVALID", async () => {
  const hostilePage = harness({
    ...sampleState(),
    pages: [{ id: 100, book_id: 1, slug: "../x" }],
  });
  assert.equal(await codeOf(hostilePage.run()), "LINK_INVALID");
  const hostileBook = harness({
    books: [{ id: 1, slug: "a b" }],
    chapters: [],
    pages: [{ id: 100, book_id: 1, slug: "ok" }],
  });
  assert.equal(await codeOf(hostileBook.run()), "LINK_INVALID");
});

test("the item cap ends the scan incomplete (a list larger than the cap)", async () => {
  const { run } = harness();
  assertIncomplete(await run({ limits: { MAX_ITEMS: 3 } }));
});

test("drafts do not count against the item cap", async () => {
  const { run } = harness();
  const page = await run({ limits: { MAX_ITEMS: 4 } });
  assert.deepEqual(ids(page), pageIds(100, 101, 102, 103));
});

test("the item cap counts distinct items across lists", async () => {
  const { run } = harness();
  // book:1 has 3 pages and book:2 one: 4 distinct > 3, though no list is.
  assertIncomplete(
    await run({
      items: [
        { id: "book:1", kind: "book" },
        { id: "book:2", kind: "book" },
      ],
      limits: { MAX_ITEMS: 3 },
    }),
  );
});

test("a list far beyond the cap stops reading early", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(2_000) });
  assertIncomplete(await run({ limits: { MAX_ITEMS: 600 } }));
  assert.equal(listRequests(fake, "pages").length, 2);
});

test("the request cap ends the scan incomplete before the next request", async () => {
  const { fake, run } = harness();
  // One call may need its request plus two retries: 1 + 3 > 3 stops the scan
  // before the chapter list.
  assertIncomplete(await run({ limits: { MAX_REQUESTS: 3 } }));
  assert.equal(fake.requests.length, 1);
});

test("a retry sequence near the end of the budget ends gracefully, never TOO_LARGE", async () => {
  const { fake, run } = harness({ ...sampleState(), pages: manyPages(1_200) });
  // books, chapters, pages offset 0; the next call would need 3 + 3 > 5.
  assertIncomplete(await run({ limits: { MAX_REQUESTS: 5 } }));
  assert.equal(listRequests(fake, "pages").length, 1);
});

test("the client's own request ceiling is an incomplete scan, not TOO_LARGE", async () => {
  const { fake, run } = harness(sampleState(), { maxRequests: 2 });
  assertIncomplete(await run());
  assert.equal(fake.requests.length, 2);
});

test("the deadline ends the scan incomplete (injected clock)", async () => {
  const { fake, run } = harness();
  let t = 0;
  fake.onBeforeRequest(() => {
    t += 1_000;
  });
  const page = await run({ now: () => t, limits: { SCAN_TIMEOUT_MS: 500 } });
  assertIncomplete(page);
  assert.equal(fake.requests.length, 1);
});

test("an aborted signal stops the scan", async () => {
  const { fake, run } = harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run({ signal: controller.signal }));
  assert.equal(fake.requests.length, 0);
});

test("two scans of an unchanged site are identical", async () => {
  const { run } = harness();
  const first = await run();
  const second = await run();
  assert.deepEqual(second, first);
});

test("renaming a book changes the hashes of its pages only", async () => {
  const { fake, run } = harness();
  const before = await run();
  fake.state.books.find((b) => b.id === 1)!.name = "Handbook v2";
  const after = await run();
  const hashes = (page: typeof before) =>
    new Map(page.items.map((i) => [i.externalId, i.contentHash]));
  const a = hashes(before);
  const b = hashes(after);
  for (const id of pageIds(100, 101, 102))
    assert.notEqual(a.get(id), b.get(id), id);
  assert.equal(a.get("bookstack:page:103"), b.get("bookstack:page:103"));
});

test("renaming a chapter changes the hashes of its pages only", async () => {
  const { fake, run } = harness();
  const before = await run();
  fake.state.chapters[0]!.name = "Basics 2";
  const after = await run();
  const byId = (page: typeof before, id: string) =>
    page.items.find((i) => i.externalId === id)!.contentHash;
  for (const id of pageIds(100, 101))
    assert.notEqual(byId(before, id), byId(after, id));
  for (const id of pageIds(102, 103))
    assert.equal(byId(before, id), byId(after, id));
});

test("a page deleted, hidden or turned into a draft between two complete scans is absent from the second", async () => {
  const { fake, run } = harness();
  const first = await run();
  assert.deepEqual(ids(first), pageIds(100, 101, 102, 103));
  fake.state.pages = fake.state.pages.filter((p) => p.id !== 100);
  fake.state.pages.find((p) => p.id === 101)!.visible = false;
  fake.state.pages.find((p) => p.id === 102)!.draft = true;
  const second = await run();
  assert.deepEqual(ids(second), pageIds(103));
  assert.equal(second.reconcileMissing, true);
});

test("a hidden book removes its pages from the next scan", async () => {
  const { fake, run } = harness();
  fake.state.books.find((b) => b.id === 2)!.visible = false;
  const page = await run();
  assert.deepEqual(ids(page), pageIds(100, 101, 102));
  assert.equal(page.reconcileMissing, true);
});

test("an invalid selection is CONFIG_INVALID and sends nothing", async () => {
  const { fake, run } = harness();
  assert.equal(
    await codeOf(run({ items: [{ id: "book:x", kind: "book" }] })),
    "CONFIG_INVALID",
  );
  assert.equal(fake.requests.length, 0);
});
