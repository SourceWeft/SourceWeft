import assert from "node:assert/strict";
import test from "node:test";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  FOREM_V1_ACCEPT,
  sampleState,
  type FakeArticle,
} from "./helpers/fake-dev";

const BASE = "https://dev.to/api";
const V1 = { accept: FOREM_V1_ACCEPT };

function make(extra: Parameters<typeof createFakeDev>[0] = {}) {
  return createFakeDev({ ...sampleState(), ...extra });
}

async function get(
  fake: ReturnType<typeof make>,
  path: string,
  headers: Record<string, string> = V1,
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fake.fetch(`${BASE}/${path}`, { method: "GET", headers });
  const text = await res.text();
  return {
    status: res.status,
    body: text === "" ? null : JSON.parse(text),
    headers: res.headers,
  };
}

test("a list is a plain array, newest first, tag_list an array and tags a string", async () => {
  const fake = make();
  const { status, body } = await get(fake, "articles?username=ben");
  assert.equal(status, 200);
  assert.ok(Array.isArray(body));
  assert.deepEqual(
    body.map((a: { id: number }) => a.id),
    [102, 101],
  );
  assert.deepEqual(body[1].tag_list, ["javascript", "webdev"]);
  assert.equal(body[1].tags, "javascript, webdev");
  assert.equal(body[1].edited_at, null);
  assert.equal(body[0].edited_at, "2026-01-03T10:00:00Z");
  assert.equal("body_html" in body[0], false);
  assert.equal("body_markdown" in body[0], false);
  assert.equal(body[0].organization.slug, "acme");
  assert.equal(body[0].user.username, "ben");
});

test("a single read swaps tag_list and tags and carries the bodies", async () => {
  const fake = make();
  const byId = await get(fake, "articles/101");
  assert.equal(byId.status, 200);
  assert.equal(byId.body.tag_list, "javascript, webdev");
  assert.deepEqual(byId.body.tags, ["javascript", "webdev"]);
  assert.equal(typeof byId.body.body_html, "string");
  assert.equal(typeof byId.body.body_markdown, "string");
  const byPath = await get(fake, "articles/ben/first-post-1a2b");
  assert.equal(byPath.body.id, 101);
  const missing = await get(fake, "articles/999");
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { error: "not found", status: 404 });
  assert.equal((await get(fake, "articles/103")).status, 404);
  assert.equal((await get(fake, "articles/ben/nope")).status, 404);
});

test("an unknown username is 200 with an empty array", async () => {
  const fake = make();
  const res = await get(fake, "articles?username=nobody");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, []);
});

test("per_page clamps to 1000, defaults to 30 and pages by page", async () => {
  const articles: FakeArticle[] = Array.from({ length: 1_005 }, (_, i) => ({
    id: i + 1,
    username: "ben",
    published_at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`,
  }));
  const fake = createFakeDev({ users: [{ username: "ben" }], articles });
  assert.equal((await get(fake, "articles?username=ben")).body.length, 30);
  assert.equal(
    (await get(fake, "articles?username=ben&per_page=5000")).body.length,
    1000,
  );
  assert.equal(
    (await get(fake, "articles?username=ben&per_page=1000&page=2")).body.length,
    5,
  );
  assert.equal(
    (await get(fake, "articles?username=ben&per_page=0")).body.length,
    1,
  );
});

test("paging past the offset limit answers the error body", async () => {
  const fake = make({ maxOffset: 2 });
  const ok = await get(fake, "articles?username=ben&per_page=1&page=3");
  assert.equal(ok.status, 200);
  const bad = await get(fake, "articles?username=ben&per_page=1&page=4");
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^Pagination offset limited to 2/);
  fake.setState({ offsetLimitStatus: 200 });
  assert.equal(
    (await get(fake, "articles?username=ben&per_page=1&page=4")).status,
    200,
  );
});

test("organization routes: info, articles and a 404 for an unknown slug", async () => {
  const fake = make();
  assert.equal((await get(fake, "organizations/acme")).body.username, "acme");
  assert.equal((await get(fake, "organizations/none")).status, 404);
  const list = await get(fake, "organizations/acme/articles");
  assert.deepEqual(
    list.body.map((a: { id: number }) => a.id),
    [201, 102],
  );
  assert.equal((await get(fake, "organizations/none/articles")).status, 404);
});

test("the user lookup carries an email field; unknown is 404", async () => {
  const fake = make();
  const res = await get(fake, "users/by_username?url=ben");
  assert.equal(res.status, 200);
  assert.equal(res.body.username, "ben");
  assert.equal(typeof res.body.email, "string");
  assert.ok(res.body.email.length > 0);
  assert.equal((await get(fake, "users/by_username?url=zed")).status, 404);
});

test("me routes need the api-key header and serve the account", async () => {
  const fake = make();
  const keyed = { ...V1, "api-key": DEFAULT_API_KEY };
  const noKey = await get(fake, "articles/me/published");
  assert.equal(noKey.status, 401);
  assert.deepEqual(noKey.body, { error: "unauthorized", status: 401 });
  assert.equal(
    (await get(fake, "articles/me", { ...V1, "api-key": "wrong" })).status,
    401,
  );
  const inQuery = await get(fake, `articles/me?api_key=${DEFAULT_API_KEY}`);
  assert.equal(inQuery.status, 401);
  const published = await get(fake, "articles/me/published", keyed);
  assert.deepEqual(
    published.body.map((a: { id: number }) => a.id),
    [102, 101],
  );
  assert.equal(typeof published.body[0].body_markdown, "string");
  const drafts = await get(fake, "articles/me/unpublished", keyed);
  assert.deepEqual(
    drafts.body.map((a: { id: number }) => a.id),
    [103],
  );
  assert.equal(drafts.body[0].published, false);
  const all = await get(fake, "articles/me/all", keyed);
  assert.equal(all.body.length, 3);
  const me = await get(fake, "users/me", keyed);
  assert.equal(me.body.username, "ben");
  assert.equal((await get(fake, "users/me")).status, 401);
});

test("hostile values can be served through raw", async () => {
  const fake = make({
    articles: [
      {
        id: 1,
        username: "ben",
        raw: { title: "## hostile\n---", url: "https://evil.example/x" },
        listRaw: { tag_list: "not,an,array" },
        singleRaw: { tags: "also-a-string" },
      },
    ],
  });
  const list = await get(fake, "articles?username=ben");
  assert.equal(list.body[0].title, "## hostile\n---");
  assert.equal(list.body[0].tag_list, "not,an,array");
  const single = await get(fake, "articles/1");
  assert.equal(single.body.url, "https://evil.example/x");
  assert.equal(single.body.tags, "also-a-string");
});

test("a request without the v1 Accept header carries a warning", async () => {
  const fake = make();
  const res = await get(fake, "articles?username=ben", {});
  assert.ok(res.headers.get("warning"));
  const ok = await get(fake, "articles?username=ben");
  assert.equal(ok.headers.get("warning"), null);
});

test("faults, header mutations and the before-request hook apply", async () => {
  const fake = make();
  fake.rateLimitNext(3);
  const limited = await fake.fetch(`${BASE}/articles`, { headers: V1 });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "3");
  fake.redirectNext("https://evil.example/", 1, 301);
  const redirected = await fake.fetch(`${BASE}/articles`, { headers: V1 });
  assert.equal(redirected.status, 301);
  fake.failNext({ networkError: true });
  await assert.rejects(fake.fetch(`${BASE}/articles`, { headers: V1 }));
  fake.mutateNext({ "x-test": "1" });
  const mutated = await fake.fetch(`${BASE}/articles`, { headers: V1 });
  assert.equal(mutated.headers.get("x-test"), "1");
  let seen = 0;
  fake.onBeforeRequest((_request, f) => {
    seen += 1;
    f.state.articles = [];
  });
  const emptied = await get(fake, "articles?username=ben");
  assert.equal(seen, 1);
  assert.deepEqual(emptied.body, []);
});

test("another host and a non-GET method are refused", async () => {
  const fake = make();
  const other = await fake.fetch("https://evil.example/api/articles");
  assert.equal(other.status, 404);
  const post = await fake.fetch(`${BASE}/articles`, {
    method: "POST",
    headers: V1,
  });
  assert.equal(post.status, 405);
});

test("the trailing-slash list route answers 200 without a redirect", async () => {
  const fake = make();
  const res = await get(fake, "articles/?username=ben");
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 2);
});
