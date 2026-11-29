import assert from "node:assert/strict";
import test from "node:test";
import {
  connectorSelectionBrowseResultSchema,
  connectorSelectionDescribeResultSchema,
  connectorSelectionSearchResultSchema,
} from "@sourceweft/contracts";
import { createDevClient } from "../src/client";
import { DevAdapterError } from "../src/adapter-error";
import { DevError } from "../src/errors";
import { MAX_BROWSE_ENTRIES } from "../src/limits";
import { browseSelection, searchSelection } from "../src/selection";
import {
  actionInput,
  credentialToken,
  harness,
  publicConfig,
  type Harness,
} from "./helpers/adapter-fixtures";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  longSlug,
  sampleState,
  type FakeArticle,
} from "./helpers/fake-dev";

type Entry = {
  id: string;
  kind: string;
  name: string;
  detail: string | null;
  selectable: boolean;
  expandable: boolean;
  disabledReason: string | null;
  size: number | null;
  modifiedAt: string | null;
};
type Browse = {
  container: { id: string; kind: string; name: string } | null;
  breadcrumbs: unknown[];
  entries: Entry[];
  cursor: string;
  hasMore: boolean;
  helpLink: unknown;
};
type Search = { entries: Entry[]; cursor: string; hasMore: boolean };
type Describe = {
  items: Array<{
    id: string;
    kind: string;
    name: string;
    detail: string | null;
    exists: boolean;
    meta: Record<string, unknown>;
  }>;
};

async function run<T>(
  h: Harness,
  action: string,
  request: Record<string, unknown>,
): Promise<T> {
  const prefix = h.adapter.getManifest().type;
  const key = prefix === "dev_account" ? credentialToken() : "";
  const { result } = await h.adapter.executeAction(
    actionInput(`${prefix}.${action}`, request, publicConfig(), key),
  );
  return result as T;
}

async function errorOf(promise: Promise<unknown>): Promise<DevAdapterError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof DevAdapterError, String(error));
    return error;
  }
  assert.fail("expected a DevAdapterError");
}

/** `count` published articles of `username`, ids 1..count, newest last id. */
function manyArticles(count: number, username = "ben"): FakeArticle[] {
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    username,
    title: `Post ${i + 1}`,
    published_at: new Date(start + i * 60_000).toISOString(),
  }));
}

function bigAccount(count: number): Harness {
  return harness({
    flavor: "public",
    fake: {
      users: [{ username: "ben", name: "Ben Hall" }],
      articles: manyArticles(count),
    },
  });
}

// ---- browse ---------------------------------------------------------------

test("browse: the public root lists nothing and sends no request", async () => {
  const h = harness({ flavor: "public" });
  for (const request of [{}, { containerId: null }]) {
    const result = await run<Browse>(h, "browse", request);
    assert.deepEqual(
      connectorSelectionBrowseResultSchema.parse(result),
      result,
    );
    assert.deepEqual(result, {
      container: null,
      breadcrumbs: [],
      entries: [],
      cursor: "",
      hasMore: false,
      helpLink: null,
    });
  }
  assert.equal(h.fake.requests.length, 0);
});

test("browse: a user container lists its published articles as leaves", async () => {
  const h = harness({ flavor: "public" });
  const result = await run<Browse>(h, "browse", { containerId: "user:ben" });
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.deepEqual(result.container, {
    id: "user:ben",
    kind: "user",
    name: "Ben Hall",
    detail: "@ben",
  });
  assert.deepEqual(result.breadcrumbs, []);
  // Newest first; the draft (103) is never listed.
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    ["article:102", "article:101"],
  );
  const first = result.entries[0]!;
  assert.equal(first.kind, "article");
  assert.equal(first.name, "Second post");
  assert.equal(first.selectable, true);
  assert.equal(first.expandable, false);
  assert.equal(first.disabledReason, null);
  assert.equal(first.size, null);
  assert.equal(first.modifiedAt, "2026-01-03T10:00:00.000Z");
  assert.equal(result.hasMore, false);
  assert.equal(result.cursor, "");
  // No API key to the public site.
  assert.ok(h.fake.requests.every((r) => !("api-key" in r.headers)));
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("browse: an organization container lists the organization's articles", async () => {
  const h = harness({ flavor: "public" });
  const result = await run<Browse>(h, "browse", { containerId: "org:acme" });
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.deepEqual(result.container, {
    id: "org:acme",
    kind: "org",
    name: "Acme Inc",
    detail: "@acme",
  });
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    ["article:201", "article:102"],
  );
});

test("browse: an unknown user or organization is NOT_FOUND", async () => {
  const h = harness({ flavor: "public" });
  for (const containerId of ["user:nobody", "org:ghost"]) {
    const error = await errorOf(run(h, "browse", { containerId }));
    assert.equal(error.code, "DEV_NOT_FOUND", containerId);
    assert.equal(error.statusCode, 422);
  }
});

test("browse: 1,200 articles are paged 500 at a time with a cursor", async () => {
  const h = bigAccount(1200);
  const seen: string[] = [];
  let cursor: string | undefined;
  const sizes: number[] = [];
  const hasMore: boolean[] = [];
  for (let call = 0; call < 6; call += 1) {
    const result: Browse = await run<Browse>(h, "browse", {
      containerId: "user:ben",
      ...(cursor === undefined ? {} : { cursor }),
    });
    assert.deepEqual(
      connectorSelectionBrowseResultSchema.parse(result),
      result,
    );
    assert.ok(result.entries.length <= MAX_BROWSE_ENTRIES);
    sizes.push(result.entries.length);
    hasMore.push(result.hasMore);
    seen.push(...result.entries.map((entry) => entry.id));
    if (!result.hasMore) {
      assert.equal(result.cursor, "");
      break;
    }
    assert.ok(result.cursor.length > 0 && result.cursor.length <= 4096);
    cursor = result.cursor;
  }
  assert.deepEqual(sizes, [500, 500, 200]);
  assert.deepEqual(hasMore, [true, true, false]);
  assert.equal(seen.length, 1200);
  assert.equal(new Set(seen).size, 1200);
  // Newest first, nothing skipped.
  assert.equal(seen[0], "article:1200");
  assert.equal(seen.at(-1), "article:1");
  // The 1,000-per-page list was read as page 1, page 1 again, page 2.
  const pages = h.fake.requests
    .filter((r) => r.path === "/api/articles")
    .map((r) => r.query.page);
  assert.deepEqual(pages, ["1", "1", "2"]);
});

test("browse: a list that ends exactly on a page boundary ends with an empty page", async () => {
  const h = bigAccount(1000);
  const first = await run<Browse>(h, "browse", { containerId: "user:ben" });
  const second = await run<Browse>(h, "browse", {
    containerId: "user:ben",
    cursor: first.cursor,
  });
  assert.equal(first.entries.length, 500);
  assert.equal(second.entries.length, 500);
  // 1,000 is a full page, so DEV may hold more: the next page says it does not.
  assert.equal(second.hasMore, true);
  const third = await run<Browse>(h, "browse", {
    containerId: "user:ben",
    cursor: second.cursor,
  });
  assert.deepEqual(third.entries, []);
  assert.equal(third.hasMore, false);
  assert.equal(third.cursor, "");
});

test("browse: page 30 is the last readable page: its cursor is accepted and a full page 30 ends the list", async () => {
  const h = bigAccount(30_000);
  const encode = (position: { p: number; o: number }) =>
    Buffer.from(JSON.stringify(position)).toString("base64url");

  // {p:30, o:0} is accepted and costs a request for page 30.
  const first = await run<Browse>(h, "browse", {
    containerId: "user:ben",
    cursor: encode({ p: 30, o: 0 }),
  });
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(first), first);
  assert.ok(h.fake.requests.some((r) => r.query.page === "30"));
  assert.equal(first.entries.length, MAX_BROWSE_ENTRIES);
  assert.equal(first.hasMore, true);
  assert.equal(first.cursor, encode({ p: 30, o: MAX_BROWSE_ENTRIES }));

  // The rest of the full page 30 ends the list: DEV cannot serve page 31.
  const last = await run<Browse>(h, "browse", {
    containerId: "user:ben",
    cursor: first.cursor,
  });
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(last), last);
  assert.equal(last.entries.length, MAX_BROWSE_ENTRIES);
  assert.equal(last.hasMore, false);
  assert.equal(last.cursor, "");
  assert.ok(h.fake.requests.every((r) => r.query.page !== "31"));
});

test("browse: a short list has no cursor", async () => {
  const h = bigAccount(500);
  const result = await run<Browse>(h, "browse", { containerId: "user:ben" });
  assert.equal(result.entries.length, 500);
  assert.equal(result.hasMore, false);
  assert.equal(result.cursor, "");
});

test("browse: a malformed container id or cursor is CONFIG_INVALID", async () => {
  const h = harness({ flavor: "public" });
  const bad: Array<Record<string, unknown>> = [
    { containerId: "article:101" },
    { containerId: "user:Ben" },
    { containerId: "user:" },
    { containerId: "user:ben/../x" },
    { containerId: 5 },
    { containerId: "user:ben", cursor: "!!!" },
    { containerId: "user:ben", cursor: 7 },
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: 0, o: 0 })).toString("base64url"),
    },
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: 1, o: 5000 })).toString(
        "base64url",
      ),
    },
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: 1, o: 0, x: 1 })).toString(
        "base64url",
      ),
    },
    // Page 31 would start at DEV's 30,000 offset, which DEV refuses.
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: 31, o: 0 })).toString(
        "base64url",
      ),
    },
    // Not the canonical base64url of any position.
    { containerId: "user:ben", cursor: "e30=" },
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: 1.5, o: 0 })).toString(
        "base64url",
      ),
    },
    {
      containerId: "user:ben",
      cursor: Buffer.from(JSON.stringify({ p: "1", o: 0 })).toString(
        "base64url",
      ),
    },
    // The public root has nothing to continue.
    { cursor: "e30" },
  ];
  for (const request of bad) {
    const error = await errorOf(run(h, "browse", request));
    assert.equal(error.code, "DEV_CONFIG_INVALID", JSON.stringify(request));
    assert.equal(error.statusCode, 400);
  }
  assert.equal(h.fake.requests.length, 0);
});

test("browse: the account root lists the member's own published articles", async () => {
  const h = harness({ flavor: "account" });
  const result = await run<Browse>(h, "browse", {});
  assert.deepEqual(connectorSelectionBrowseResultSchema.parse(result), result);
  assert.equal(result.container, null);
  assert.deepEqual(result.breadcrumbs, []);
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    ["article:102", "article:101"],
  );
  assert.ok(result.entries.every((e) => !e.expandable && e.selectable));
  assert.equal(result.hasMore, false);
  // Only the keyed own-articles route, and the key only in its header.
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/articles/me/published"],
  );
  assert.equal(h.fake.requests[0]!.headers["api-key"], DEFAULT_API_KEY);
  assert.ok(!h.fake.requests[0]!.url.includes(DEFAULT_API_KEY));
});

test("browse: the account flavor has no containers", async () => {
  const h = harness({ flavor: "account" });
  for (const containerId of ["user:ben", "org:acme"]) {
    const error = await errorOf(run(h, "browse", { containerId }));
    assert.equal(error.code, "DEV_CONFIG_INVALID");
  }
  assert.equal(h.fake.requests.length, 0);
});

test("browse: a wrong key is reauth_required", async () => {
  const h = harness({ flavor: "account" });
  const error = await errorOf(
    h.adapter.executeAction(
      actionInput(
        "dev_account.browse",
        {},
        publicConfig(),
        credentialToken({ username: "ben", secret: "not-the-key-1234" }),
      ),
    ),
  );
  assert.equal(error.code, "DEV_REAUTH_REQUIRED");
});

test("browse: a malformed stored credential fails before any scope opens", async () => {
  const h = harness({ flavor: "account" });
  await errorOf(
    h.adapter.executeAction(
      actionInput("dev_account.browse", {}, publicConfig(), "not json"),
    ),
  );
  assert.equal(h.opened(), 0);
});

test("actions do not need a config with items (the connector may still be empty)", async () => {
  const h = harness({ flavor: "public" });
  const { result } = await h.adapter.executeAction(
    actionInput("dev.browse", { containerId: "user:ben" }, {}),
  );
  assert.equal((result as Browse).entries.length, 2);
});

// ---- search ---------------------------------------------------------------

test("search: a dev.to article URL resolves to one article entry", async () => {
  const h = harness({ flavor: "public" });
  const variants = [
    "https://dev.to/ben/first-post-1a2b",
    "  https://dev.to/ben/first-post-1a2b  ",
    "https://dev.to/ben/first-post-1a2b/",
    "https://dev.to/ben/first-post-1a2b?utm_source=x&a=b",
    "https://dev.to/ben/first-post-1a2b/?x=1#section",
    "https://dev.to/ben/first-post-1a2b#top",
    "HTTPS://DEV.TO/ben/first-post-1a2b",
  ];
  for (const query of variants) {
    const result = await run<Search>(h, "search", { query });
    assert.deepEqual(
      connectorSelectionSearchResultSchema.parse(result),
      result,
    );
    assert.equal(result.entries.length, 1, query);
    const [entry] = result.entries;
    assert.equal(entry!.id, "article:101");
    assert.equal(entry!.kind, "article");
    assert.equal(entry!.name, "First post");
    assert.equal(entry!.detail, "@ben");
    assert.equal(entry!.selectable, true);
    assert.equal(entry!.expandable, false);
    assert.equal(result.hasMore, false);
    assert.equal(result.cursor, "");
  }
  // The request never carries the query string or fragment.
  for (const request of h.fake.requests) {
    assert.equal(request.path, "/api/articles/ben/first-post-1a2b");
    assert.equal(request.search, "");
  }
});

test("search: an article URL for an article that does not exist is empty", async () => {
  const h = harness({ flavor: "public" });
  const result = await run<Search>(h, "search", {
    query: "https://dev.to/ben/nope-0000",
  });
  assert.deepEqual(result, { entries: [], cursor: "", hasMore: false });
  // A draft is a 404 on a single read too.
  const draft = await run<Search>(h, "search", {
    query: "https://dev.to/ben/a-draft-5e6f",
  });
  assert.deepEqual(draft.entries, []);
});

test("search: anything that is not a strict dev.to article URL or a name is empty, never an error", async () => {
  const h = harness({ flavor: "public" });
  const queries = [
    "https://example.com/ben/first-post-1a2b",
    "http://dev.to/ben/first-post-1a2b",
    "https://www.dev.to/ben/first-post-1a2b",
    "https://dev.to.evil.example/ben/first-post-1a2b",
    "https://dev.to@evil.example/ben/first-post-1a2b",
    "https://ben@dev.to/ben/first-post-1a2b",
    "https://ben:pw@dev.to/ben/first-post-1a2b",
    "https://dev.to:443/ben/first-post-1a2b",
    "https://dev.to:8080/ben/first-post-1a2b",
    "https://dev.to/ben",
    "https://dev.to/ben/",
    "https://dev.to/",
    "https://dev.to/ben/first-post-1a2b/extra",
    "https://dev.to/ben/../ada/first-post-1a2b",
    "https://dev.to/ben/./first-post-1a2b",
    "https://dev.to//ben/first-post-1a2b",
    "https://dev.to/ben/first%2Dpost",
    "https://dev.to/ben/first post",
    "https://dev.to\\@evil.example/ben/x",
    "https://dev.to/" + "a".repeat(40) + "/slug",
    "javascript:alert(1)",
    "https://dev.to/ben/" + "s".repeat(256),
    "x".repeat(31),
    "a".repeat(5000),
    "!!!",
    "@",
    "@@ben",
    "ben smith",
    "ben-smith",
    "ben.smith",
    "@ben!",
    "../etc/passwd",
    "   ",
  ];
  for (const query of queries) {
    const result = await run<Search>(h, "search", { query });
    assert.deepEqual(
      result,
      { entries: [], cursor: "", hasMore: false },
      query.slice(0, 60),
    );
  }
  assert.equal(h.fake.requests.length, 0);
});

test("search: a name is looked up as user and as organization", async () => {
  const h = harness({
    flavor: "public",
    fake: {
      users: [
        { username: "ben", name: "Ben Hall" },
        { username: "acme", name: "Acme Person" },
      ],
      organizations: [
        { slug: "acme", name: "Acme Inc" },
        { slug: "onlyorg", name: "Only Org" },
      ],
      articles: [],
    },
  });
  const ben = await run<Search>(h, "search", { query: "ben" });
  assert.deepEqual(connectorSelectionSearchResultSchema.parse(ben), ben);
  assert.deepEqual(ben.entries, [
    {
      id: "user:ben",
      kind: "user",
      name: "Ben Hall",
      detail: "@ben",
      selectable: true,
      expandable: true,
      disabledReason: null,
      size: null,
      modifiedAt: null,
    },
  ]);
  assert.deepEqual(
    (await run<Search>(h, "search", { query: "@ben" })).entries,
    ben.entries,
  );
  assert.deepEqual(
    (await run<Search>(h, "search", { query: "  @BEN " })).entries,
    ben.entries,
  );
  const orgOnly = await run<Search>(h, "search", { query: "@onlyorg" });
  assert.deepEqual(
    orgOnly.entries.map((e) => [e.id, e.kind, e.name, e.expandable]),
    [["org:onlyorg", "org", "Only Org", true]],
  );
  // The same name under both kinds is two entries.
  const both = await run<Search>(h, "search", { query: "acme" });
  assert.deepEqual(
    both.entries.map((e) => [e.id, e.kind, e.name]),
    [
      ["user:acme", "user", "Acme Person"],
      ["org:acme", "org", "Acme Inc"],
    ],
  );
  const neither = await run<Search>(h, "search", { query: "nobody" });
  assert.deepEqual(neither, { entries: [], cursor: "", hasMore: false });
  const longest = await run<Search>(h, "search", { query: "n".repeat(30) });
  assert.deepEqual(longest.entries, []);
  // Only the two lookups are made, each as a read-only GET.
  assert.ok(h.fake.requests.every((r) => r.method === "GET"));
  assert.ok(h.fake.requests.every((r) => !("api-key" in r.headers)));
});

test("search: a user without a display name falls back to the username", async () => {
  const h = harness({
    flavor: "public",
    fake: { users: [{ username: "ben", raw: { name: "" } }], articles: [] },
  });
  const result = await run<Search>(h, "search", { query: "ben" });
  assert.equal(result.entries[0]!.name, "ben");
});

test("search: the lookup's email never surfaces in any result", async () => {
  const h = harness({ flavor: "public" });
  const results = [
    await run(h, "search", { query: "ben" }),
    await run(h, "search", { query: "@ada" }),
    await run(h, "browse", { containerId: "user:ben" }),
    await run(h, "describe", { ids: ["user:ben", "user:ada"] }),
  ];
  assert.ok(!JSON.stringify(results).includes("private.invalid"));
  assert.ok(!JSON.stringify(results).includes("@private"));
});

test("search: a cursor is refused and a non-string query is CONFIG_INVALID", async () => {
  const h = harness({ flavor: "public" });
  for (const request of [
    { query: "ben", cursor: "abc" },
    { query: 5 },
    { query: null },
    {},
  ]) {
    const error = await errorOf(run(h, "search", request));
    assert.equal(error.code, "DEV_CONFIG_INVALID", JSON.stringify(request));
  }
  // An empty cursor is the same as none.
  const ok = await run<Search>(h, "search", { query: "ben", cursor: "" });
  assert.equal(ok.entries.length, 1);
});

test("search: the account flavor finds only the member's own article by URL", async () => {
  const h = harness({ flavor: "account" });
  const own = await run<Search>(h, "search", {
    query: "https://dev.to/ben/first-post-1a2b",
  });
  assert.deepEqual(
    own.entries.map((e) => e.id),
    ["article:101"],
  );
  assert.equal(h.fake.requests[0]!.headers["api-key"], DEFAULT_API_KEY);
  // Another member's article and names (no containers in the account flavor)
  // are empty.
  const other = await run<Search>(h, "search", {
    query: "https://dev.to/ada/notes-9c0d",
  });
  assert.deepEqual(other.entries, []);
  const before = h.fake.requests.length;
  const named = await run<Search>(h, "search", { query: "ben" });
  assert.deepEqual(named.entries, []);
  assert.equal(h.fake.requests.length, before);
});

// ---- describe -------------------------------------------------------------

test("describe: kind-qualified ids map to names and unknown ids are omitted", async () => {
  const h = harness({ flavor: "public" });
  const result = await run<Describe>(h, "describe", {
    ids: [
      "user:ben",
      "org:acme",
      "article:101",
      "user:nobody",
      "org:ghost",
      "article:999",
      "article:103",
      "user:ben",
    ],
  });
  assert.deepEqual(
    connectorSelectionDescribeResultSchema.parse(result),
    result,
  );
  assert.deepEqual(
    result.items.map((i) => [i.id, i.kind, i.name, i.exists]),
    [
      ["user:ben", "user", "Ben Hall", true],
      ["org:acme", "org", "Acme Inc", true],
      ["article:101", "article", "First post", true],
    ],
  );
  assert.ok(result.items.every((i) => i.detail === null));
  assert.ok(result.items.every((i) => Object.keys(i.meta).length === 0));
  assert.ok(h.fake.requests.every((r) => !("api-key" in r.headers)));
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("describe: a user and an organization of one name are described apart", async () => {
  const h = harness({
    flavor: "public",
    fake: {
      users: [{ username: "acme", name: "Acme Person" }],
      organizations: [{ slug: "acme", name: "Acme Inc" }],
      articles: [],
    },
  });
  const result = await run<Describe>(h, "describe", {
    ids: ["org:acme", "user:acme"],
  });
  assert.deepEqual(
    result.items.map((i) => [i.id, i.name]),
    [
      ["org:acme", "Acme Inc"],
      ["user:acme", "Acme Person"],
    ],
  );
});

test("describe: malformed ids and bad counts are CONFIG_INVALID before any request", async () => {
  const h = harness({ flavor: "public" });
  const hundredOne = Array.from({ length: 101 }, (_, i) => `article:${i + 1}`);
  const bad: Array<Record<string, unknown>> = [
    {},
    { ids: "user:ben" },
    { ids: [] },
    { ids: hundredOne },
    { ids: ["ben"] },
    { ids: ["user:Ben"] },
    { ids: ["article:0"] },
    { ids: ["article:12345678901"] },
    { ids: ["article:abc"] },
    { ids: ["team:ben"] },
    { ids: [5] },
    { ids: ["user:ben", "../x"] },
  ];
  for (const request of bad) {
    const error = await errorOf(run(h, "describe", request));
    assert.equal(error.code, "DEV_CONFIG_INVALID", JSON.stringify(request));
  }
  assert.equal(h.fake.requests.length, 0);
});

test("describe: 100 ids are accepted", async () => {
  const h = harness({
    flavor: "public",
    fake: { articles: manyArticles(100) },
  });
  const ids = Array.from({ length: 100 }, (_, i) => `article:${i + 1}`);
  const result = await run<Describe>(h, "describe", { ids });
  assert.equal(result.items.length, 100);
});

test("describe: the account flavor accepts article ids only and uses its key", async () => {
  const h = harness({ flavor: "account" });
  const result = await run<Describe>(h, "describe", {
    ids: ["article:101", "article:999"],
  });
  assert.deepEqual(
    result.items.map((i) => i.id),
    ["article:101"],
  );
  assert.ok(h.fake.requests.every((r) => r.headers["api-key"]));
  const error = await errorOf(run(h, "describe", { ids: ["user:ben"] }));
  assert.equal(error.code, "DEV_CONFIG_INVALID");
});

// ---- failures and the deadline -------------------------------------------

test("a DEV failure during a selection action keeps its fixed error and closes the scope", async () => {
  const h = harness({ flavor: "public" });
  h.fake.failNext({ status: 500 }, 10);
  const error = await errorOf(run(h, "search", { query: "ben" }));
  assert.equal(error.statusCode, 502);
  assert.ok(error.code.startsWith("DEV_"));
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("deadline: an action overrunning its deadline is a thrown fixed error, never a partial result", async () => {
  const h = harness({
    flavor: "public",
    limits: { ACTION_DEADLINE_MS: 20, minRequestGapMs: 400 },
  });
  // Describe makes several lookups; the request gap pushes the second one
  // past the deadline.
  const error = await errorOf(
    run(h, "describe", { ids: ["user:ben", "user:ada", "org:acme"] }),
  );
  assert.equal(error.code, "DEV_SITE_UNREACHABLE");
  assert.equal(error.statusCode, 502);
  assert.equal(h.fake.requests.length, 1);
  assert.equal(h.closed(), 1);
});

test("deadline: a hung request is cancelled at the deadline and the scope closes", async () => {
  for (const [action, request] of [
    ["browse", { containerId: "user:ben" }],
    ["search", { query: "ben" }],
    ["describe", { ids: ["user:ben"] }],
  ] as const) {
    const h = harness({ flavor: "public", limits: { ACTION_DEADLINE_MS: 10 } });
    h.fake.failNext({ hang: true }, 10);
    const error = await errorOf(run(h, action, request));
    assert.equal(error.code, "DEV_SITE_UNREACHABLE", action);
    assert.equal(h.closed(), 1, action);
  }
});

test("deadline: the injected clock bounds browse and search", async () => {
  const fake = createFakeDev(sampleState());
  const client = createDevClient({
    fetch: fake.fetch,
    limits: { minRequestGapMs: 0 },
  });
  // The clock jumps past the deadline after the first read of it.
  let ticks = 0;
  const now = () => (ticks++ === 0 ? 0 : 61_000);
  for (const run of [
    () =>
      browseSelection({
        client,
        flavor: "public",
        request: { containerId: "user:ben" },
        now,
      }),
    () =>
      searchSelection({
        client,
        flavor: "public",
        request: { query: "ben" },
        now,
      }),
  ]) {
    ticks = 0;
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof DevError);
      assert.equal(error.code, "SITE_UNREACHABLE");
      return true;
    });
  }
  assert.equal(fake.requests.length, 0);
});

test("an unwired action prefix is still unsupported", async () => {
  const h = harness({ flavor: "public" });
  const error = await errorOf(
    h.adapter.executeAction(actionInput("dev.delete", {}, publicConfig())),
  );
  assert.equal(error.code, "DEV_UNSUPPORTED_ACTION");
});

test("search: a dev.to URL with a long real-world slug resolves", async () => {
  for (const length of [200, 255]) {
    const slug = longSlug(length);
    const h = harness({
      flavor: "public",
      fake: {
        ...sampleState(),
        articles: [{ id: 601, username: "ben", slug, title: "Long one" }],
      },
    });
    const result = await run<Search>(h, "search", {
      query: `https://dev.to/ben/${slug}?utm_source=x`,
    });
    assert.equal(result.entries.length, 1, String(length));
    assert.equal(result.entries[0]!.id, "article:601");
    assert.equal(h.fake.requests[0]!.path, `/api/articles/ben/${slug}`);
  }
});
