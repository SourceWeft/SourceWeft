import assert from "node:assert/strict";
import test from "node:test";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";
const HEADERS = {
  Authorization: `Token ${DEFAULT_TOKEN_ID}:${DEFAULT_TOKEN_SECRET}`,
  Accept: "application/json",
};

function make(extra: Partial<Parameters<typeof createFakeBookstack>[0]> = {}) {
  return createFakeBookstack({ siteBase: SITE, ...sampleState(), ...extra });
}

async function get(
  fake: FakeBookstack,
  path: string,
  headers: Record<string, string> = HEADERS,
) {
  const response = await fake.fetch(`${SITE}${path}`, {
    method: "GET",
    headers,
    redirect: "manual",
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, body, response };
}

type List = { data: Record<string, unknown>[]; total: number };

test("authentication: missing, wrong and valid tokens", async () => {
  const fake = make();
  const missing = await get(fake, "/api/books", {});
  assert.equal(missing.status, 401);
  assert.deepEqual(Object.keys((missing.body as { error: object }).error), [
    "code",
    "message",
  ]);
  const wrong = await get(fake, "/api/books", {
    Authorization: `Token ${DEFAULT_TOKEN_ID}:nope`,
  });
  assert.equal(wrong.status, 401);
  const bearer = await get(fake, "/api/books", {
    Authorization: `Bearer ${DEFAULT_TOKEN_ID}:${DEFAULT_TOKEN_SECRET}`,
  });
  assert.equal(bearer.status, 401);
  // A token in the query string is not accepted.
  const query = await get(
    fake,
    `/api/books?token=${DEFAULT_TOKEN_ID}:${DEFAULT_TOKEN_SECRET}`,
    {},
  );
  assert.equal(query.status, 401);
  assert.equal((await get(fake, "/api/books")).status, 200);
});

test("a user without API access gets 403 after a correct token", async () => {
  const fake = make({ apiAccess: false });
  const ok = await get(fake, "/api/books");
  assert.equal(ok.status, 403);
  assert.equal((ok.body as { error: { code: number } }).error.code, 403);
  const wrong = await get(fake, "/api/books", { Authorization: "Token a:b" });
  assert.equal(wrong.status, 401);
});

test("lists answer { data, total } with count clamped to 500 and offset", async () => {
  const pages = Array.from({ length: 620 }, (_, i) => ({
    id: i + 1,
    book_id: 1,
  }));
  const fake = make({ pages });
  const first = (await get(fake, "/api/pages?count=9999")).body as List;
  assert.equal(first.total, 620);
  assert.equal(first.data.length, 500);
  assert.equal(first.data[0]!.id, 1);
  const second = (await get(fake, "/api/pages?count=500&offset=500"))
    .body as List;
  assert.equal(second.data.length, 120);
  assert.equal(second.data[0]!.id, 501);
  const dflt = (await get(fake, "/api/pages")).body as List;
  assert.equal(dflt.data.length, 100);
  const zero = (await get(fake, "/api/pages?count=0")).body as List;
  assert.equal(zero.data.length, 1);
});

test("sort orders by field and direction; a literal plus decodes to a space and is read as plus", async () => {
  const fake = make();
  const desc = (await get(fake, "/api/pages?sort=-id")).body as List;
  assert.deepEqual(
    desc.data.map((r) => r.id),
    [104, 103, 102, 101, 100],
  );
  const asc = (await get(fake, "/api/pages?sort=%2Bid")).body as List;
  assert.deepEqual(
    asc.data.map((r) => r.id),
    [100, 101, 102, 103, 104],
  );
  const byName = (await get(fake, "/api/pages?sort=%2Bname")).body as List;
  assert.equal(byName.data[0]!.name, "Elsewhere");
  assert.equal((await get(fake, "/api/pages?sort=bogus")).status, 400);
});

test("filters: eq, ne, gt, like, and an unknown field is ignored", async () => {
  const fake = make();
  const byBook = (await get(fake, "/api/pages?filter[book_id]=2")).body as List;
  assert.deepEqual(
    byBook.data.map((r) => r.id),
    [103],
  );
  assert.equal(byBook.total, 1);
  const byChapter = (await get(fake, "/api/pages?filter[chapter_id]=10"))
    .body as List;
  assert.equal(byChapter.total, 2);
  const ne = (await get(fake, "/api/pages?filter[book_id:ne]=1")).body as List;
  assert.deepEqual(
    ne.data.map((r) => r.id),
    [103],
  );
  const gt = (await get(fake, "/api/pages?filter[id:gt]=102")).body as List;
  assert.deepEqual(
    gt.data.map((r) => r.id),
    [103, 104],
  );
  const encoded = (await get(fake, "/api/pages?filter%5Bid%5D=101"))
    .body as List;
  assert.deepEqual(
    encoded.data.map((r) => r.id),
    [101],
  );
  const unknown = (await get(fake, "/api/pages?filter[nothing]=x"))
    .body as List;
  assert.equal(unknown.total, 5);
});

test("like uses % and _ as wildcards and a backslash as the escape, case-insensitively", async () => {
  const fake = make({
    books: [{ id: 1 }],
    pages: [
      { id: 1, book_id: 1, name: "100% sure" },
      { id: 2, book_id: 1, name: "100 sure" },
      { id: 3, book_id: 1, name: "a_b" },
      { id: 4, book_id: 1, name: "axb" },
      { id: 5, book_id: 1, name: "back\\slash" },
      { id: 6, book_id: 1, name: "it's" },
    ],
  });
  const ids = async (value: string) =>
    (
      (
        await get(
          fake,
          `/api/pages?filter[name:like]=${encodeURIComponent(value)}`,
        )
      ).body as List
    ).data.map((r) => r.id);
  assert.deepEqual(await ids("%SURE"), [1, 2]);
  assert.deepEqual(await ids("100\\% sure"), [1]);
  assert.deepEqual(await ids("a_b"), [3, 4]);
  assert.deepEqual(await ids("a\\_b"), [3]);
  assert.deepEqual(await ids("back\\\\slash"), [5]);
  assert.deepEqual(await ids("%'%"), [6]);
});

test("page list items carry book_slug, chapter_id 0 for a direct page, no body and no url", async () => {
  const fake = make();
  const list = (await get(fake, "/api/pages")).body as List;
  const overview = list.data.find((r) => r.id === 102)!;
  assert.equal(overview.chapter_id, 0);
  assert.equal(overview.book_slug, "handbook");
  assert.equal(overview.draft, false);
  assert.ok(!("html" in overview));
  assert.ok(!("url" in overview));
  const intro = list.data.find((r) => r.id === 100)!;
  assert.equal(intro.chapter_id, 10);
});

test("drafts are listed unless listDrafts is false", async () => {
  const fake = make();
  const withDrafts = (await get(fake, "/api/pages")).body as List;
  assert.ok(withDrafts.data.some((r) => r.draft === true));
  fake.state.listDrafts = false;
  const without = (await get(fake, "/api/pages")).body as List;
  assert.ok(without.data.every((r) => r.draft === false));
});

test("a page read has html, tags and no url or book_slug; hidden and missing items are 404", async () => {
  const fake = make();
  const read = (await get(fake, "/api/pages/100")).body as Record<
    string,
    unknown
  >;
  assert.equal(read.html, "<p>Body 100</p>");
  assert.deepEqual(read.tags, [
    { name: "audience", value: "everyone", order: 0 },
  ]);
  assert.ok(!("url" in read));
  assert.ok(!("book_slug" in read));
  fake.state.pages[0]!.visible = false;
  assert.equal((await get(fake, "/api/pages/100")).status, 404);
  assert.equal((await get(fake, "/api/pages/9999")).status, 404);
  assert.equal((await get(fake, "/api/books/1")).status, 200);
  assert.equal((await get(fake, "/api/chapters/10")).status, 200);
  assert.equal((await get(fake, "/api/chapters/999")).status, 404);
});

test("hiding a book hides its chapters and pages from lists and reads", async () => {
  const fake = make();
  fake.state.books[0]!.visible = false;
  const books = (await get(fake, "/api/books")).body as List;
  assert.deepEqual(
    books.data.map((r) => r.id),
    [2],
  );
  assert.equal(((await get(fake, "/api/chapters")).body as List).total, 0);
  assert.deepEqual(
    ((await get(fake, "/api/pages")).body as List).data.map((r) => r.id),
    [103],
  );
  assert.equal((await get(fake, "/api/pages/100")).status, 404);
});

test("raw overrides serve hostile values", async () => {
  const fake = make({
    pages: [
      {
        id: 1,
        book_id: 1,
        raw: { slug: "../../etc", name: "<script>x</script>", total: 5 },
      },
    ],
  });
  const row = ((await get(fake, "/api/pages")).body as List).data[0]!;
  assert.equal(row.slug, "../../etc");
  assert.equal(row.name, "<script>x</script>");
});

test("a trailing slash answers 301 to the slash-less URL with the query", async () => {
  const fake = make();
  const res = await get(fake, "/api/pages/?count=1");
  assert.equal(res.status, 301);
  assert.equal(
    res.response.headers.get("location"),
    `${SITE}/api/pages?count=1`,
  );
});

test("a subfolder site serves only under its base path", async () => {
  const fake = createFakeBookstack({
    siteBase: `${SITE}/wiki`,
    ...sampleState(),
  });
  const ok = await fake.fetch(`${SITE}/wiki/api/books`, { headers: HEADERS });
  assert.equal(ok.status, 200);
  const root = await fake.fetch(`${SITE}/api/books`, { headers: HEADERS });
  assert.equal(root.status, 404);
  const slash = await fake.fetch(`${SITE}/wiki/api/books/`, {
    headers: HEADERS,
  });
  assert.equal(slash.status, 301);
  assert.equal(slash.headers.get("location"), `${SITE}/wiki/api/books`);
});

test("a site that is not BookStack answers HTML or 404; other hosts and methods are refused", async () => {
  const html = make({ notBookstack: "html" });
  const a = await get(html, "/api/books");
  assert.equal(a.status, 200);
  assert.equal(typeof a.body, "string");
  const missing = make({ notBookstack: "not-found" });
  assert.equal((await get(missing, "/api/books")).status, 404);
  const fake = make();
  const other = await fake.fetch("https://other.example/api/books", {
    headers: HEADERS,
  });
  assert.equal(other.status, 404);
  const post = await fake.fetch(`${SITE}/api/books`, {
    method: "POST",
    headers: HEADERS,
  });
  assert.equal(post.status, 405);
});

test("faults, redirects, rate limits and mutations apply to the next requests only", async () => {
  const fake = make();
  fake.failNext({ status: 503 });
  assert.equal((await get(fake, "/api/books")).status, 503);
  assert.equal((await get(fake, "/api/books")).status, 200);

  fake.rateLimitNext(7);
  const limited = await get(fake, "/api/books");
  assert.equal(limited.status, 429);
  assert.equal(limited.response.headers.get("retry-after"), "7");

  fake.rateLimitNextWithoutRetryAfter();
  const bare = await get(fake, "/api/books");
  assert.equal(bare.status, 429);
  assert.equal(bare.response.headers.get("retry-after"), null);

  fake.redirectNext("https://evil.example/", 1, 307);
  const moved = await get(fake, "/api/books");
  assert.equal(moved.status, 307);
  assert.equal(moved.response.headers.get("location"), "https://evil.example/");

  fake.mutateNext({ "x-test": "1" });
  assert.equal(
    (await get(fake, "/api/books")).response.headers.get("x-test"),
    "1",
  );
  assert.equal(
    (await get(fake, "/api/books")).response.headers.get("x-test"),
    null,
  );

  assert.equal(fake.requests.length, 7);
});

test("the beforeRequest hook can change the total between two reads of a list", async () => {
  const fake = make();
  fake.onBeforeRequest((request, f) => {
    if (request.query.offset === "1") f.state.pages.pop();
  });
  const first = (await get(fake, "/api/pages?count=1")).body as List;
  const second = (await get(fake, "/api/pages?count=1&offset=1")).body as List;
  assert.equal(first.total, 5);
  assert.equal(second.total, 4);
});
