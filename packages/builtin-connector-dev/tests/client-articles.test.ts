import assert from "node:assert/strict";
import test from "node:test";
import { createDevClient, type DevClient } from "../src/client";
import { DevError, type DevErrorCode } from "../src/errors";
import { PER_PAGE } from "../src/limits";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  longSlug,
  sampleState,
  type FakeDev,
} from "./helpers/fake-dev";

function setup(keyed = false): { fake: FakeDev; client: DevClient } {
  const fake = createFakeDev(sampleState());
  const client = createDevClient({
    fetch: fake.fetch,
    ...(keyed ? { apiKey: DEFAULT_API_KEY } : {}),
    now: () => 0,
    sleep: async () => undefined,
  });
  return { fake, client };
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

test("listUserArticles reads a user's published list with per_page 1000", async () => {
  const { fake, client } = setup();
  const items = await client.listUserArticles("ben", 1);
  assert.deepEqual(
    items.map((a) => a.id),
    [102, 101],
  );
  const request = fake.requests[0]!;
  assert.equal(request.path, "/api/articles");
  assert.equal(request.query.username, "ben");
  assert.equal(request.query.per_page, String(PER_PAGE));
  assert.equal(request.query.page, "1");
  assert.deepEqual(items[0]!.tags, ["devops"]);
  assert.equal(items[0]!.organization, "Acme Inc");
});

test("an unknown username lists as empty, not an error", async () => {
  const { client } = setup();
  assert.deepEqual(await client.listUserArticles("nobody", 1), []);
});

test("listOrgArticles reads the organization's list and a missing one is NOT_FOUND", async () => {
  const { fake, client } = setup();
  const items = await client.listOrgArticles("acme", 2);
  assert.deepEqual(items, []);
  assert.equal(fake.requests[0]!.path, "/api/organizations/acme/articles");
  assert.equal(fake.requests[0]!.query.page, "2");
  assert.equal(fake.requests[0]!.query.per_page, String(PER_PAGE));
  assert.equal(await codeOf(client.listOrgArticles("ghost", 1)), "NOT_FOUND");
});

test("the offset-limit error body is BAD_RESPONSE, not an empty list", async () => {
  const fake = createFakeDev({ ...sampleState(), maxOffset: 0 });
  const limited = createDevClient({ fetch: fake.fetch });
  assert.equal(
    await codeOf(limited.listUserArticles("ben", 2)),
    "BAD_RESPONSE",
  );
});

test("listOwnArticles uses the keyed me routes", async () => {
  const { fake, client } = setup(true);
  const published = await client.listOwnArticles("published", 1);
  assert.deepEqual(published.map((a) => a.id).sort(), [101, 102]);
  assert.equal(fake.requests[0]!.path, "/api/articles/me/published");
  assert.equal(fake.requests[0]!.query.per_page, String(PER_PAGE));
  const drafts = await client.listOwnArticles("unpublished", 1);
  assert.deepEqual(
    drafts.map((a) => a.id),
    [103],
  );
  assert.equal(fake.requests[1]!.path, "/api/articles/me/unpublished");
});

test("keyed helpers refuse a public client without sending anything", async () => {
  const { fake, client } = setup(false);
  assert.equal(
    await codeOf(client.listOwnArticles("published", 1)),
    "CONFIG_INVALID",
  );
  assert.equal(await codeOf(client.getMe()), "CONFIG_INVALID");
  assert.equal(fake.requests.length, 0);
});

test("getMe reads only username and name", async () => {
  const { client } = setup(true);
  const me = await client.getMe();
  assert.deepEqual(me, { username: "ben", name: "Ben Hall" });
  assert.ok(!JSON.stringify(me).includes("private.invalid"));
});

test("getArticle reads a single article with its body, null for 404", async () => {
  const { fake, client } = setup();
  const found = await client.getArticle(102);
  assert.equal(found?.id, 102);
  assert.equal(found?.bodyHtml, "<p>Body 102</p>");
  assert.deepEqual(found?.tags, ["devops"]);
  assert.equal(fake.requests[0]!.path, "/api/articles/102");
  assert.equal(await client.getArticle(9_999), null);
});

test("a draft is null for a public single read", async () => {
  const { client } = setup();
  assert.equal(await client.getArticle(103), null);
});

test("getArticleBySlug reads by username and slug, null for 404", async () => {
  const { fake, client } = setup();
  const found = await client.getArticleBySlug("ben", "first-post-1a2b");
  assert.equal(found?.id, 101);
  assert.equal(fake.requests[0]!.path, "/api/articles/ben/first-post-1a2b");
  assert.equal(await client.getArticleBySlug("ben", "nothing-here"), null);
});

test("getUser and getOrg return the lookups, null for 404, and never the email", async () => {
  const { fake, client } = setup();
  const user = await client.getUser("ada");
  assert.deepEqual(user, { username: "ada", name: "Ada Lovelace" });
  assert.equal(fake.requests[0]!.path, "/api/users/by_username");
  assert.equal(fake.requests[0]!.query.url, "ada");
  assert.ok(!JSON.stringify(user).includes("private.invalid"));
  assert.equal(await client.getUser("nobody"), null);
  assert.deepEqual(await client.getOrg("acme"), {
    username: "acme",
    name: "Acme Inc",
  });
  assert.equal(fake.requests[2]!.path, "/api/organizations/acme");
  assert.equal(await client.getOrg("ghost"), null);
});

test("a malformed answer is BAD_RESPONSE and never a partial object", async () => {
  const fake = createFakeDev({
    ...sampleState(),
    articles: [
      {
        id: 301,
        username: "ben",
        raw: { published_at: null },
      },
    ],
  });
  const client = createDevClient({ fetch: fake.fetch });
  assert.equal(await codeOf(client.listUserArticles("ben", 1)), "BAD_RESPONSE");
  assert.equal(await codeOf(client.getArticle(301)), "BAD_RESPONSE");
});

test("invalid arguments are CONFIG_INVALID and send nothing", async () => {
  const { fake, client } = setup();
  const bad: Promise<unknown>[] = [
    client.listUserArticles("a b", 1),
    client.listUserArticles("ben", 0),
    client.listUserArticles("ben", 1.5),
    client.listUserArticles("ben", Number.NaN),
    client.listOrgArticles("../x", 1),
    client.getArticle(0),
    client.getArticle(1.5),
    client.getArticle(10_000_000_000),
    client.getArticleBySlug("ben", "a/b"),
    client.getUser("a&b"),
    client.getOrg(""),
  ];
  for (const promise of bad) {
    assert.equal(await codeOf(promise), "CONFIG_INVALID");
  }
  assert.equal(fake.requests.length, 0);
});

test("a 404 is decided from the status alone, whatever its body says", async () => {
  const client = createDevClient({
    fetch: async () =>
      new Response("not json {{{", {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
  });
  assert.equal(await client.getArticle(5), null);
  assert.equal(await client.getUser("ben"), null);
  assert.equal(await client.getOrg("acme"), null);
  assert.equal(await client.getArticleBySlug("ben", "x"), null);
  assert.equal(await codeOf(client.listOrgArticles("acme", 1)), "NOT_FOUND");
  assert.equal(await codeOf(client.listUserArticles("ben", 1)), "NOT_FOUND");
});

test("an empty-string api key is rejected before any request", async () => {
  const fake = createFakeDev(sampleState());
  const client = createDevClient({ fetch: fake.fetch, apiKey: "" });
  assert.equal(await codeOf(client.getMe()), "BAD_CREDENTIALS");
  assert.equal(
    await codeOf(client.listOwnArticles("published", 1)),
    "BAD_CREDENTIALS",
  );
  assert.equal(fake.requests.length, 0);
});

test("a long real-world slug lists, reads by slug, and 256 characters is refused", async () => {
  const slug = longSlug(210);
  const edge = longSlug(255);
  const fake = createFakeDev({
    ...sampleState(),
    articles: [
      { id: 401, username: "ben", slug },
      { id: 402, username: "ben", slug: edge },
    ],
  });
  const client = createDevClient({
    fetch: fake.fetch,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  const listed = await client.listUserArticles("ben", 1);
  assert.deepEqual(listed.map((a) => a.slug).sort(), [slug, edge].sort());
  assert.equal((await client.getArticleBySlug("ben", edge))?.id, 402);
  assert.equal((await client.getArticleBySlug("ben", slug))?.id, 401);
  const before = fake.requests.length;
  assert.equal(
    await codeOf(client.getArticleBySlug("ben", longSlug(256))),
    "CONFIG_INVALID",
  );
  assert.equal(fake.requests.length, before);
});
