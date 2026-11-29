import assert from "node:assert/strict";
import test from "node:test";
import { createDevClient, type DevClient } from "../src/client";
import { DevError, type DevErrorCode } from "../src/errors";
import { MAX_SCAN_RESTARTS, PER_PAGE } from "../src/limits";
import {
  scanDev,
  SCAN_NARROW_WARNING,
  SCAN_UNSTABLE_WARNING,
  type ScanLimits,
} from "../src/scan";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  longSlug,
  sampleState,
  type FakeArticle,
  type FakeDev,
  type FakeDevOptions,
} from "./helpers/fake-dev";

type Item = { id: string; kind: string };
const user = (name: string): Item => ({ id: `user:${name}`, kind: "user" });
const org = (name: string): Item => ({ id: `org:${name}`, kind: "org" });
const article = (id: number): Item => ({
  id: `article:${id}`,
  kind: "article",
});

type RunOptions = {
  items?: Item[];
  username?: string;
  limits?: Partial<ScanLimits>;
  now?: () => number;
  signal?: AbortSignal;
};

function harness(
  flavor: "public" | "account",
  options: FakeDevOptions = sampleState(),
): {
  fake: FakeDev;
  client: DevClient;
  run: (opts?: RunOptions) => ReturnType<typeof scanDev>;
} {
  const fake = createFakeDev(options);
  const client = createDevClient({
    fetch: fake.fetch,
    ...(flavor === "account" ? { apiKey: DEFAULT_API_KEY } : {}),
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  return {
    fake,
    client,
    run: (opts = {}) =>
      scanDev({
        client,
        flavor,
        ...(flavor === "account" ? { username: opts.username ?? "ben" } : {}),
        items: opts.items ?? [],
        ...(opts.limits ? { limits: opts.limits } : {}),
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      }),
  };
}

async function codeOf(promise: Promise<unknown>): Promise<DevErrorCode> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof DevError, String(error));
    return error.code;
  }
  assert.fail("expected a DevError");
}

function bulk(username: string, count: number, firstId = 1000): FakeArticle[] {
  return Array.from({ length: count }, (_, i) => ({
    id: firstId + i,
    username,
    title: `Post ${i}`,
    // Strictly increasing, so the list order (newest first) is fixed.
    published_at: new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString(),
    tags: ["bulk"],
  }));
}

function ids(page: { items: { externalId: string }[] }): string[] {
  return page.items.map((i) => i.externalId);
}

test("a user with 2,300 articles takes three pages and one stability re-read", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 2_300),
  });
  const page = await h.run({ items: [user("big")] });
  assert.equal(page.items.length, 2_300);
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.checkpoint, null);
  assert.deepEqual(page.warnings, []);
  assert.deepEqual(
    h.fake.requests.map((r) => r.query.page),
    ["1", "2", "3", "1"],
  );
  assert.ok(
    h.fake.requests.every((r) => r.query.per_page === String(PER_PAGE)),
  );
});

test("a single short page needs no re-read", async () => {
  const h = harness("public");
  const page = await h.run({ items: [user("ben")] });
  assert.deepEqual(ids(page), ["dev:article:101", "dev:article:102"]);
  assert.equal(h.fake.requests.length, 1);
});

test("a user, an organization and an article selected together", async () => {
  const h = harness("public");
  const page = await h.run({
    items: [user("ada"), org("acme"), article(103)],
  });
  // ada: 201, 202; acme: 102, 201; article 103 is an unpublished draft (404).
  assert.deepEqual(ids(page), [
    "dev:article:102",
    "dev:article:201",
    "dev:article:202",
  ]);
  assert.equal(page.reconcileMissing, true);
});

test("an article selected directly and through its user appears once", async () => {
  const h = harness("public");
  const page = await h.run({ items: [user("ben"), article(101)] });
  assert.deepEqual(ids(page), ["dev:article:101", "dev:article:102"]);
  // The list already carried 101: no single read is spent on it.
  assert.ok(h.fake.requests.every((r) => r.path === "/api/articles"));
});

test("a directly selected article is read once and carries the same hash", async () => {
  const h = harness("public");
  const direct = await h.run({ items: [article(101)] });
  const listed = await h.run({ items: [user("ben")] });
  assert.equal(direct.items.length, 1);
  assert.deepEqual(
    direct.items[0],
    listed.items.find((i) => i.externalId === "dev:article:101"),
  );
});

test("an unknown username is an empty, complete, reconciling scan", async () => {
  const h = harness("public");
  const page = await h.run({ items: [user("nobody")] });
  assert.deepEqual(page.items, []);
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
});

test("an unknown organization is NOT_FOUND, never an empty list", async () => {
  const h = harness("public");
  assert.equal(await codeOf(h.run({ items: [org("ghost")] })), "NOT_FOUND");
});

test("a selected article that 404s is skipped", async () => {
  const h = harness("public");
  const page = await h.run({ items: [article(999999), article(101)] });
  assert.deepEqual(ids(page), ["dev:article:101"]);
  assert.equal(page.reconcileMissing, true);
});

test("the first page shifting once restarts the list and then succeeds", async () => {
  const state = {
    users: [{ username: "big" }],
    articles: bulk("big", 1_500),
  };
  const h = harness("public", state);
  let added = false;
  h.fake.onBeforeRequest((request, fake) => {
    // Just before the re-read of page 1 (the third request).
    if (!added && fake.requests.length === 3 && request.query.page === "1") {
      added = true;
      fake.state.articles.push({
        id: 99_999,
        username: "big",
        published_at: "2030-01-01T00:00:00Z",
      });
    }
  });
  const page = await h.run({ items: [user("big")] });
  assert.equal(added, true);
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.items.length, 1_501);
  // 3 requests, then the restarted list: 2 pages + re-read.
  assert.equal(h.fake.requests.length, 3 + 3);
});

test("the first id unchanged but the last id of page 1 changed restarts the list", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 1_500),
  });
  let removed = false;
  h.fake.onBeforeRequest((request, fake) => {
    // Just before the re-read of page 1 (the third request): drop an article
    // from the middle of page 1, so the newest id is the same but the last id
    // of the page is now the first of page 2.
    if (!removed && fake.requests.length === 3 && request.query.page === "1") {
      removed = true;
      // Ids run 1000..2499, newest first: 1999 sits mid-page 1.
      fake.state.articles = fake.state.articles.filter((a) => a.id !== 1_999);
    }
  });
  const page = await h.run({ items: [user("big")] });
  assert.equal(removed, true);
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.items.length, 1_499);
  assert.ok(!ids(page).includes("dev:article:1999"));
  // 3 requests, then the restarted list: 2 pages + re-read.
  assert.equal(h.fake.requests.length, 3 + 3);
});

test("a stable list of exactly 2,000 takes two full pages, an empty third and one re-read", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 2_000),
  });
  const page = await h.run({ items: [user("big")] });
  assert.equal(page.items.length, 2_000);
  assert.equal(page.reconcileMissing, true);
  assert.deepEqual(page.warnings, []);
  assert.deepEqual(
    h.fake.requests.map((r) => r.query.page),
    ["1", "2", "3", "1"],
  );
});

test("a list that always shifts gives the incomplete result", async () => {
  const state = {
    users: [{ username: "big" }],
    articles: bulk("big", 1_500),
  };
  const h = harness("public", state);
  let next = 50_000;
  h.fake.onBeforeRequest((_request, fake) => {
    fake.state.articles.push({
      id: next++,
      username: "big",
      published_at: new Date(Date.UTC(2031, 0, 1) + next * 1000).toISOString(),
    });
  });
  const page = await h.run({ items: [user("big")] });
  assert.deepEqual(page.items, []);
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, false);
  assert.equal(page.checkpoint, null);
  assert.deepEqual(page.warnings, [SCAN_UNSTABLE_WARNING]);
  assert.equal(h.fake.requests.length, (MAX_SCAN_RESTARTS + 1) * 3);
});

test("the item cap gives an incomplete, non-reconciling result", async () => {
  const h = harness("public");
  const page = await h.run({
    items: [user("ben"), user("ada")],
    limits: { MAX_ITEMS: 3 },
  });
  assert.deepEqual(page.items, []);
  assert.equal(page.reconcileMissing, false);
  assert.deepEqual(page.warnings, [SCAN_NARROW_WARNING]);
});

test("a list larger than the item cap stops without reading it all", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 2_300),
  });
  const page = await h.run({
    items: [user("big")],
    limits: { MAX_ITEMS: 1_500 },
  });
  assert.equal(page.reconcileMissing, false);
  assert.deepEqual(page.warnings, [SCAN_NARROW_WARNING]);
  assert.equal(h.fake.requests.length, 2);
});

test("the request cap gives an incomplete, non-reconciling result", async () => {
  const h = harness("public", {
    users: [{ username: "ben" }],
    articles: bulk("ben", 20),
  });
  const page = await h.run({
    items: Array.from({ length: 20 }, (_, i) => article(1000 + i)),
    limits: { MAX_REQUESTS: 6 },
  });
  assert.deepEqual(page.items, []);
  assert.equal(page.reconcileMissing, false);
  assert.deepEqual(page.warnings, [SCAN_NARROW_WARNING]);
  // The budget keeps MAX_RETRIES + 1 requests of headroom: calls start at
  // request counts 0, 1, 2 and 3 only.
  assert.equal(h.fake.requests.length, 4);
});

test("the client's own request ceiling is an incomplete scan, not a failure", async () => {
  const fake = createFakeDev({
    users: [{ username: "ben" }],
    articles: bulk("ben", 5),
  });
  const client = createDevClient({
    fetch: fake.fetch,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0, maxRequests: 2 },
  });
  const page = await scanDev({
    client,
    flavor: "public",
    items: Array.from({ length: 5 }, (_, i) => article(1000 + i)),
  });
  assert.equal(page.reconcileMissing, false);
  assert.deepEqual(page.warnings, [SCAN_NARROW_WARNING]);
});

test("the deadline (injected clock) gives an incomplete result", async () => {
  const h = harness("public");
  let t = 0;
  const page = await h.run({
    items: [article(101), article(102), article(201)],
    limits: { SCAN_TIMEOUT_MS: 1_000 },
    now: () => {
      t += 400;
      return t;
    },
  });
  assert.deepEqual(page.items, []);
  assert.equal(page.reconcileMissing, false);
  assert.deepEqual(page.warnings, [SCAN_NARROW_WARNING]);
});

test("a 500 mid-list throws BAD_RESPONSE", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 2_300),
  });
  h.fake.failNext({ status: 500 }, 3, (r) => r.query.page === "2");
  assert.equal(await codeOf(h.run({ items: [user("big")] })), "BAD_RESPONSE");
});

test("the offset-limit error body throws BAD_RESPONSE", async () => {
  const h = harness("public", {
    users: [{ username: "big" }],
    articles: bulk("big", 2_300),
    maxOffset: 1_500,
    offsetLimitStatus: 200,
  });
  assert.equal(await codeOf(h.run({ items: [user("big")] })), "BAD_RESPONSE");
});

test("a non-array list body throws BAD_RESPONSE", async () => {
  const h = harness("public");
  h.fake.failNext({ status: 200, body: '{"articles":[]}' });
  assert.equal(await codeOf(h.run({ items: [user("ben")] })), "BAD_RESPONSE");
});

test("a hostile article url throws LINK_INVALID", async () => {
  const h = harness("public", {
    ...sampleState(),
    articles: [
      {
        id: 1,
        username: "ben",
        url: "https://evil.example/ben/x",
      },
    ],
  });
  assert.equal(await codeOf(h.run({ items: [user("ben")] })), "LINK_INVALID");
});

test("items and hashes are identical across two scans of an unchanged fake", async () => {
  const h = harness("public");
  const items = [user("ben"), org("acme"), article(202)];
  const a = await h.run({ items });
  const b = await h.run({ items });
  assert.deepEqual(a, b);
});

test("an edit, a retitle and a tag change change only that article's hash", async () => {
  const h = harness("public");
  const items = [user("ben"), user("ada")];
  const hashes = async (): Promise<Record<string, string>> =>
    Object.fromEntries(
      (await h.run({ items })).items.map((i) => [
        i.externalId,
        i.contentHash ?? "",
      ]),
    );
  const before = await hashes();
  const find = (id: number): FakeArticle =>
    h.fake.state.articles.find((a) => a.id === id)!;

  find(101).edited_at = "2026-02-01T00:00:00Z";
  const afterEdit = await hashes();
  find(102).title = "Second post, renamed";
  const afterRetitle = await hashes();
  find(201).tags = ["engines", "history"];
  const afterTags = await hashes();

  const changed = (a: Record<string, string>, b: Record<string, string>) =>
    Object.keys(a)
      .filter((k) => a[k] !== b[k])
      .sort();
  assert.deepEqual(changed(before, afterEdit), ["dev:article:101"]);
  assert.deepEqual(changed(afterEdit, afterRetitle), ["dev:article:102"]);
  assert.deepEqual(changed(afterRetitle, afterTags), ["dev:article:201"]);
});

test("an article unpublished between two complete scans is absent from the second", async () => {
  const h = harness("public");
  const items = [user("ben")];
  const first = await h.run({ items });
  assert.ok(ids(first).includes("dev:article:101"));
  h.fake.state.articles.find((a) => a.id === 101)!.published = false;
  const second = await h.run({ items });
  assert.deepEqual(ids(second), ["dev:article:102"]);
  assert.equal(second.reconcileMissing, true);
});

test("the account flavor checks the key's account, then lists its published articles through the public list", async () => {
  const h = harness("account");
  const page = await h.run();
  assert.deepEqual(ids(page), ["dev:article:101", "dev:article:102"]);
  assert.equal(page.reconcileMissing, true);
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me", "/api/articles"],
  );
  // `me/published` items carry no `edited_at`, so the scan hash would miss an
  // edit; the public list carries it (checked with a real key, 2026-11-30).
  const list = h.fake.requests[1]!;
  assert.equal(list.query.username, "ben");
  assert.ok(
    h.fake.requests.every((r) => r.headers["api-key"] === DEFAULT_API_KEY),
  );
});

test("the account flavor refuses a key that belongs to another account", async () => {
  const h = harness("account", { ...sampleState(), account: "ada" });
  assert.equal(await codeOf(h.run()), "BAD_CREDENTIALS");
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me"],
  );
});

test("the account flavor hashes an edited article like the public flavor does", async () => {
  const account = harness("account");
  const accountPage = await account.run();
  const publicHarness = harness("public");
  const publicPage = await publicHarness.run({ items: [user("ben")] });
  const edited = (page: {
    items: { externalId: string; contentHash?: string | null }[];
  }) => page.items.find((i) => i.externalId === "dev:article:102")?.contentHash;
  assert.ok(edited(accountPage));
  assert.equal(edited(accountPage), edited(publicPage));
});

test("the account flavor sees an edit of a never-edited article", async () => {
  const h = harness("account");
  const before = (await h.run()).items.find(
    (i) => i.externalId === "dev:article:101",
  )?.contentHash;
  h.fake.state.articles.find((a) => a.id === 101)!.edited_at =
    "2026-02-01T00:00:00Z";
  const after = (await h.run()).items.find(
    (i) => i.externalId === "dev:article:101",
  )?.contentHash;
  assert.ok(before && after);
  assert.notEqual(after, before);
});

test("the account flavor needs the account username for the list scan", async () => {
  const h = harness("account");
  assert.equal(
    await codeOf(scanDev({ client: h.client, flavor: "account", items: [] })),
    "CONFIG_INVALID",
  );
  assert.equal(h.fake.requests.length, 0);
});

test("the account flavor with article items reads only those articles", async () => {
  const h = harness("account");
  const page = await h.run({ items: [article(102), article(201)] });
  assert.deepEqual(ids(page), ["dev:article:102", "dev:article:201"]);
  assert.ok(
    h.fake.requests.every((r) => /^\/api\/articles\/\d+$/.test(r.path)),
  );
  assert.equal(h.fake.requests.length, 2);
});

test("the account flavor refuses user and organization items", async () => {
  const h = harness("account");
  assert.equal(await codeOf(h.run({ items: [user("ben")] })), "CONFIG_INVALID");
  assert.equal(h.fake.requests.length, 0);
});

test("the public flavor needs a selection and never sends a key", async () => {
  const h = harness("public");
  assert.equal(await codeOf(h.run({ items: [] })), "CONFIG_INVALID");
  assert.equal(h.fake.requests.length, 0);
  await h.run({ items: [user("ben"), org("acme"), article(101)] });
  assert.ok(h.fake.requests.length > 0);
  assert.ok(h.fake.requests.every((r) => r.headers["api-key"] === undefined));
});

test("the account flavor maps 401 and 403 to BAD_CREDENTIALS", async () => {
  const h = harness("account");
  h.fake.failNext({ status: 403 });
  assert.equal(await codeOf(h.run()), "BAD_CREDENTIALS");
  const h2 = harness("account");
  h2.fake.failNext({ status: 401 });
  assert.equal(await codeOf(h2.run()), "BAD_CREDENTIALS");
});

test("the key appears in no result, warning or error", async () => {
  const h = harness("account");
  const page = await h.run();
  assert.ok(!JSON.stringify(page).includes(DEFAULT_API_KEY));
  const capped = await h.run({ limits: { MAX_ITEMS: 1 } });
  assert.ok(!JSON.stringify(capped).includes(DEFAULT_API_KEY));
  h.fake.failNext({ status: 500 }, 3);
  try {
    await h.run();
    assert.fail("expected an error");
  } catch (error) {
    assert.ok(error instanceof DevError);
    assert.ok(!JSON.stringify(error).includes(DEFAULT_API_KEY));
    assert.ok(!error.message.includes(DEFAULT_API_KEY));
  }
});

test("an aborted signal fails with a DevError", async () => {
  const h = harness("public");
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    await codeOf(h.run({ items: [user("ben")], signal: controller.signal })),
    "SITE_UNREACHABLE",
  );
});

test("an article with a 210-character slug scans with a valid item", async () => {
  const slug = longSlug(210);
  const h = harness("public", {
    ...sampleState(),
    articles: [
      { id: 501, username: "ben", slug, title: "Long slug" },
      ...sampleState().articles.filter((a) => a.username === "ben"),
    ],
  });
  const page = await h.run({ items: [user("ben")] });
  const item = page.items.find((i) => i.externalId === "dev:article:501");
  assert.ok(item);
  assert.equal(item.externalUri, `https://dev.to/ben/${slug}`);
  assert.equal(item.metadata.slug, slug);
  assert.match(item.contentHash as string, /^[0-9a-f]{64}$/);
});

test("a list page with a 256-character slug fails with BAD_RESPONSE", async () => {
  const h = harness("public", {
    ...sampleState(),
    articles: [{ id: 502, username: "ben", slug: longSlug(256) }],
  });
  assert.equal(await codeOf(h.run({ items: [user("ben")] })), "BAD_RESPONSE");
});
