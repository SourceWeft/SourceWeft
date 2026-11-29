import assert from "node:assert/strict";
import test from "node:test";
import {
  ConnectorItemSkipError,
  type ConnectorDiscoveryPage,
  type ConnectorItem,
} from "@sourceweft/contracts";
import { createDevAdapter } from "../src/adapter";
import { DevAdapterError } from "../src/adapter-error";
import { DEV_ERROR_MESSAGES } from "../src/errors";
import { MAX_READINESS_LOOKUPS } from "../src/limits";
import { SCAN_NARROW_WARNING } from "../src/scan";
import {
  accountConfig,
  actionInput,
  baseInput,
  credentialToken,
  harness,
  publicConfig,
  sel,
  type Harness,
} from "./helpers/adapter-fixtures";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  sampleState,
} from "./helpers/fake-dev";

async function collect(
  pages: AsyncIterable<ConnectorDiscoveryPage>,
): Promise<ConnectorDiscoveryPage[]> {
  const out: ConnectorDiscoveryPage[] = [];
  for await (const page of pages) out.push(page);
  return out;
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

const KEYED = (h: Harness) =>
  h.fake.requests.filter((r) => "api-key" in r.headers);

const ITEM_STUB = (externalId: string): ConnectorItem => ({
  externalId,
  externalUri: null,
  title: "x",
  mimeType: "text/markdown",
  sizeBytes: null,
  externalUpdatedAt: null,
  contentHash: "h",
  metadata: {},
});

// ---- identity -------------------------------------------------------------

test("the public adapter is a no-auth connector without a credential surface", () => {
  const { adapter } = harness({ flavor: "public" });
  assert.equal(adapter.capabilityId, "sourceweft/dev");
  assert.equal(adapter.getManifest().type, "dev");
  assert.deepEqual(adapter.getManifest().auth, { kind: "none" });
  assert.equal("credentialIdentity" in adapter, false);
});

test("the account adapter is an api_key connector with a credential identity", () => {
  const { adapter } = harness({ flavor: "account" });
  assert.equal(adapter.capabilityId, "sourceweft/dev");
  assert.equal(adapter.getManifest().type, "dev_account");
  assert.deepEqual(adapter.getManifest().auth, {
    kind: "credential",
    scheme: "api_key",
  });
  assert.equal(typeof adapter.credentialIdentity, "function");
});

test("the adapter's credential identity ignores the key and the username case", () => {
  const { adapter } = harness({ flavor: "account" });
  const a = adapter.credentialIdentity!({}, { username: "Ben", secret: "one" });
  const b = adapter.credentialIdentity!({}, { username: "bEN", secret: "two" });
  const c = adapter.credentialIdentity!({}, { username: "ada", secret: "one" });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("the adapter's credential identity rejects a bad username with a fixed error", () => {
  const { adapter } = harness({ flavor: "account" });
  assert.throws(
    () =>
      adapter.credentialIdentity!({}, { username: "bad name", secret: "k" }),
    (error: unknown) =>
      error instanceof DevAdapterError &&
      error.code === "DEV_REAUTH_REQUIRED" &&
      !error.message.includes("bad name"),
  );
});

// ---- readiness: public ----------------------------------------------------

test("readiness: a public selection of a user, an organization and an article is ready, and no article is read", async () => {
  const h = harness({ flavor: "public" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben", "org:acme", "article:101"))),
  );
  assert.deepEqual(result, { ready: true });
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/by_username", "/api/organizations/acme"],
  );
  assert.ok(
    h.fake.requests.every((r) => !/^\/api\/articles\/\d+$/.test(r.path)),
  );
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("readiness: an unknown user or organization is not_found", async () => {
  for (const id of ["user:nobody", "org:ghost"]) {
    const h = harness({ flavor: "public" });
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(publicConfig(sel(id))),
    );
    assert.equal(result.ready, false, id);
    assert.equal(result.reason, "not_found", id);
    assert.equal(result.message, DEV_ERROR_MESSAGES.NOT_FOUND);
    assert.ok(!JSON.stringify(result).includes(id.split(":")[1]!));
    assert.equal(h.closed(), h.opened());
  }
});

test("readiness: every selected user and organization is checked, the first missing one fails", async () => {
  const h = harness({ flavor: "public" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben", "user:nobody", "org:acme"))),
  );
  assert.equal(result.reason, "not_found");
  assert.equal(h.fake.requests.length, 2);
});

test("readiness: a redirect is blocked_endpoint", async () => {
  const h = harness({ flavor: "public" });
  h.fake.redirectNext("https://evil.example/");
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben"))),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "blocked_endpoint");
  assert.equal(h.closed(), h.opened());
});

test("readiness: an unreachable service and a rate limit map", async () => {
  const h = harness({ flavor: "public", limits: { retryDelayMs: 0 } });
  h.fake.failNext({ networkError: true }, 3);
  assert.equal(
    (
      await h.adapter.checkSyncReadiness!(
        baseInput(publicConfig(sel("user:ben"))),
      )
    ).reason,
    "unreachable",
  );
  const limited = harness({
    flavor: "public",
    limits: { retryDelayMs: 0, maxRetries: 0 },
  });
  limited.fake.rateLimitNextWithoutRetryAfter(1);
  assert.equal(
    (
      await limited.adapter.checkSyncReadiness!(
        baseInput(publicConfig(sel("user:ben"))),
      )
    ).reason,
    "rate_limited",
  );
});

test("readiness: the user lookup's email is never surfaced", async () => {
  const h = harness({ flavor: "public" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben"))),
  );
  assert.ok(!JSON.stringify(result).includes("private.invalid"));
  assert.ok(!JSON.stringify(h.warnings).includes("private.invalid"));
});

test("readiness: a hung request hits the deadline and still closes the scope", async () => {
  const h = harness({ flavor: "public", limits: { ACTION_DEADLINE_MS: 5 } });
  h.fake.failNext({ hang: true }, 1);
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben"))),
  );
  assert.equal(result.reason, "unreachable");
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("readiness: a deadline that passes between two lookups is a failure, never ready", async () => {
  // The request gap makes the second lookup wait; the deadline falls inside
  // that wait, after the first lookup has already succeeded.
  const h = harness({
    flavor: "public",
    limits: { ACTION_DEADLINE_MS: 20, minRequestGapMs: 400 },
  });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben", "user:ada", "org:acme"))),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "unreachable");
  assert.equal(h.fake.requests.length, 1);
  assert.equal(h.opened(), 1);
  assert.equal(h.closed(), 1);
});

test("readiness: the second of several lookups hanging past the deadline is a failure, never ready", async () => {
  const h = harness({ flavor: "public", limits: { ACTION_DEADLINE_MS: 20 } });
  h.fake.failNext({ hang: true }, 1, (request) => request.query.url === "ada");
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel("user:ben", "user:ada", "org:acme"))),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "unreachable");
  assert.deepEqual(
    h.fake.requests.map((request) => request.query.url),
    ["ben", "ada"],
  );
  assert.equal(h.closed(), 1);
});

test("readiness: 101 selected users make exactly 100 lookups and are ready", async () => {
  const names = Array.from({ length: 101 }, (_, i) => `u${i}`);
  const h = harness({
    flavor: "public",
    fake: { users: names.map((username) => ({ username })) },
  });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(sel(...names.map((n) => `user:${n}`)))),
  );
  assert.deepEqual(result, { ready: true });
  assert.equal(h.fake.requests.length, MAX_READINESS_LOOKUPS);
  assert.equal(MAX_READINESS_LOOKUPS, 100);
  // The first 100 in selection order were looked up; the 101st was not.
  assert.equal(h.fake.requests.at(-1)!.query.url, "u99");
});

test("readiness: an unknown organization beyond position 100 is not caught by readiness (the scan catches it)", async () => {
  const names = Array.from({ length: 100 }, (_, i) => `u${i}`);
  const items = sel(...names.map((n) => `user:${n}`), "org:ghost");
  const h = harness({
    flavor: "public",
    fake: { users: names.map((username) => ({ username })) },
  });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(publicConfig(items)),
  );
  assert.deepEqual(result, { ready: true });
  assert.equal(h.fake.requests.length, 100);
  assert.ok(h.fake.requests.every((r) => !r.path.includes("ghost")));
  // The scan then aborts with NOT_FOUND: the organization's list route 404s.
  const error = await errorOf(
    collect(h.adapter.discoverPages!(baseInput(publicConfig(items)))),
  );
  assert.equal(error.code, "DEV_NOT_FOUND");
});

test("readiness: an unknown user or organization within the first 100 is still not_found", async () => {
  // The bad item is the 100th, the last one readiness looks up.
  const names = Array.from({ length: 99 }, (_, i) => `u${i}`);
  for (const bad of ["user:nobody", "org:ghost"]) {
    const h = harness({
      flavor: "public",
      fake: { users: names.map((username) => ({ username })) },
    });
    const items = sel(...names.map((n) => `user:${n}`), bad);
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(publicConfig(items)),
    );
    assert.equal(result.reason, "not_found", bad);
  }
});

// ---- readiness: account ---------------------------------------------------

test("readiness: the account is checked first and selected articles are not looked up", async () => {
  const h = harness({ flavor: "account" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(
      accountConfig(sel("article:101", "article:102")),
      credentialToken(),
      "dev_account",
    ),
  );
  assert.deepEqual(result, { ready: true });
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me"],
  );
  assert.ok(
    h.fake.requests.every((r) => r.headers["api-key"] === DEFAULT_API_KEY),
  );
});

test("readiness: an own article that only exists as unpublished keeps the account ready", async () => {
  const h = harness({ flavor: "account" });
  // Article 103 is ben's unpublished draft: the public read answers 404.
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(
      accountConfig(sel("article:103", "article:999999")),
      credentialToken(),
      "dev_account",
    ),
  );
  assert.deepEqual(result, { ready: true });
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me"],
  );
});

test("readiness: an empty account selection is ready (it means all of the member's articles)", async () => {
  const h = harness({ flavor: "account" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(accountConfig([]), credentialToken(), "dev_account"),
  );
  assert.deepEqual(result, { ready: true });
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me"],
  );
});

test("readiness: the stored username matches case-insensitively", async () => {
  const h = harness({ flavor: "account" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(
      accountConfig([]),
      credentialToken({ username: "BEN", secret: DEFAULT_API_KEY }),
      "dev_account",
    ),
  );
  assert.equal(result.ready, true);
});

test("readiness: a wrong key is reauth_required", async () => {
  const h = harness({ flavor: "account" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(
      accountConfig([]),
      credentialToken({ username: "ben", secret: "WrongKeyWrongKeyWrongKey1" }),
      "dev_account",
    ),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "reauth_required");
  assert.equal(result.message, DEV_ERROR_MESSAGES.BAD_CREDENTIALS);
  assert.equal(h.closed(), h.opened());
});

test("readiness: a valid key of another user is reauth_required (BAD_CREDENTIALS)", async () => {
  // The key belongs to ada, the stored username is ben.
  const h = harness({
    flavor: "account",
    fake: { ...sampleState(), account: "ada" },
  });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(
      accountConfig(sel("article:101")),
      credentialToken(),
      "dev_account",
    ),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "reauth_required");
  assert.equal(result.message, DEV_ERROR_MESSAGES.BAD_CREDENTIALS);
  // Nothing past the account check ran.
  assert.deepEqual(
    h.fake.requests.map((r) => r.path),
    ["/api/users/me"],
  );
});

test("readiness: a malformed stored credential is reauth_required before any request or scope", async () => {
  for (const token of ["", "not-json", JSON.stringify({ username: "ben" })]) {
    const h = harness({ flavor: "account" });
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(accountConfig([]), token, "dev_account"),
    );
    assert.equal(result.reason, "reauth_required");
    assert.equal(h.fake.requests.length, 0);
    assert.equal(h.opened(), 0);
  }
});

test("readiness: the account's email is never surfaced", async () => {
  const h = harness({ flavor: "account" });
  const result = await h.adapter.checkSyncReadiness!(
    baseInput(accountConfig([]), credentialToken(), "dev_account"),
  );
  assert.ok(!JSON.stringify([result, h.warnings]).includes("private.invalid"));
});

// ---- config validation ----------------------------------------------------

test("an empty public selection is CONFIG_INVALID through the real adapter in discover, extract and readiness", async () => {
  for (const config of [
    publicConfig([]),
    {},
    { items: null },
    { items: "user:ben" },
  ]) {
    const h = harness({ flavor: "public" });
    const readiness = await h.adapter.checkSyncReadiness!(baseInput(config));
    assert.equal(readiness.ready, false);
    assert.equal(readiness.reason, "config_invalid");

    const discovered = await errorOf(
      collect(h.adapter.discoverPages!(baseInput(config))),
    );
    assert.equal(discovered.code, "DEV_CONFIG_INVALID");
    assert.equal(discovered.statusCode, 400);

    const viaDiscover = await errorOf(
      (async () => {
        for await (const _item of h.adapter.discover(baseInput(config))) {
          // drain
        }
      })(),
    );
    assert.equal(viaDiscover.code, "DEV_CONFIG_INVALID");

    const extracted = await errorOf(
      h.adapter.extract({
        ...baseInput(config),
        item: ITEM_STUB("dev:article:101"),
      }),
    );
    assert.equal(extracted.code, "DEV_CONFIG_INVALID");

    assert.equal(h.fake.requests.length, 0);
    assert.equal(h.opened(), 0);
  }
});

test("a kind that is not the id prefix is rejected before any request", async () => {
  const bad = { items: [{ id: "org:acme", kind: "user" }] };
  const h = harness({ flavor: "public" });
  assert.equal(
    (await h.adapter.checkSyncReadiness!(baseInput(bad))).reason,
    "config_invalid",
  );
  assert.equal(
    (await errorOf(collect(h.adapter.discoverPages!(baseInput(bad))))).code,
    "DEV_CONFIG_INVALID",
  );
  assert.equal(
    (
      await errorOf(
        h.adapter.extract({
          ...baseInput(bad),
          item: ITEM_STUB("dev:article:101"),
        }),
      )
    ).code,
    "DEV_CONFIG_INVALID",
  );
  assert.equal(h.fake.requests.length, 0);
});

test("malformed selections are CONFIG_INVALID", async () => {
  const many = Array.from({ length: 501 }, (_, i) => ({
    id: `article:${i + 1}`,
    kind: "article",
  }));
  const cases: unknown[] = [
    [
      { id: "user:ben", kind: "user" },
      { id: "user:ben", kind: "user" },
    ],
    [{ id: "user:Ben", kind: "user" }],
    [{ id: "user:", kind: "user" }],
    [{ id: "article:0", kind: "article" }],
    [{ id: "article:01", kind: "article" }],
    [{ id: "user:ben" }],
    [{ id: "user:ben", kind: "user", extra: 1 }],
    [null],
    ["user:ben"],
    [{ id: 5, kind: "user" }],
    many,
  ];
  for (const items of cases) {
    const h = harness({ flavor: "public" });
    const result = await h.adapter.checkSyncReadiness!(baseInput({ items }));
    assert.equal(
      result.reason,
      "config_invalid",
      JSON.stringify(items).slice(0, 80),
    );
    assert.equal(h.fake.requests.length, 0);
  }
});

test("the account flavor accepts article items only", async () => {
  const h = harness({ flavor: "account" });
  for (const items of [sel("user:ben"), sel("org:acme")]) {
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(accountConfig(items), credentialToken(), "dev_account"),
    );
    assert.equal(result.reason, "config_invalid");
  }
  assert.equal(h.fake.requests.length, 0);
});

test("includeUnpublished: true is CONFIG_INVALID everywhere until it is built", async () => {
  const config = accountConfig([], { includeUnpublished: true });
  const token = credentialToken();
  const h = harness({ flavor: "account" });
  assert.equal(
    (
      await h.adapter.checkSyncReadiness!(
        baseInput(config, token, "dev_account"),
      )
    ).reason,
    "config_invalid",
  );
  assert.equal(
    (
      await errorOf(
        collect(
          h.adapter.discoverPages!(baseInput(config, token, "dev_account")),
        ),
      )
    ).code,
    "DEV_CONFIG_INVALID",
  );
  assert.equal(
    (
      await errorOf(
        h.adapter.extract({
          ...baseInput(config, token, "dev_account"),
          item: ITEM_STUB("dev:article:101"),
        }),
      )
    ).code,
    "DEV_CONFIG_INVALID",
  );
  assert.equal(h.fake.requests.length, 0);
});

test("includeUnpublished: false (or absent) is accepted; a non-boolean is not", async () => {
  const h = harness({ flavor: "account" });
  const token = credentialToken();
  for (const extra of [{ includeUnpublished: false }, {}]) {
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(accountConfig([], extra), token, "dev_account"),
    );
    assert.equal(result.ready, true);
  }
  for (const value of ["true", 1, null]) {
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(
        accountConfig([], { includeUnpublished: value }),
        token,
        "dev_account",
      ),
    );
    assert.equal(result.reason, "config_invalid");
  }
});

// ---- discover and extract -------------------------------------------------

test("the public flavor round-trips discover and extract", async () => {
  const h = harness({ flavor: "public" });
  const config = publicConfig(sel("user:ben", "org:acme"));
  const items: ConnectorItem[] = [];
  for await (const item of h.adapter.discover(baseInput(config))) {
    items.push(item);
  }
  assert.deepEqual(
    items.map((i) => i.externalId),
    ["dev:article:101", "dev:article:102", "dev:article:201"],
  );
  for (const item of items) {
    const out = await h.adapter.extract({ ...baseInput(config), item });
    assert.ok("contentText" in out);
    assert.equal(out.item.contentHash, item.contentHash);
    assert.match(out.contentText, new RegExp(`^# ${item.title}\\n`));
  }
  assert.equal(h.closed(), h.opened());
});

test("the account flavor round-trips discover and extract with the key", async () => {
  const h = harness({ flavor: "account" });
  const config = accountConfig([]);
  const token = credentialToken();
  const pages = await collect(
    h.adapter.discoverPages!(baseInput(config, token, "dev_account")),
  );
  assert.equal(pages.length, 1);
  const [page] = pages as [ConnectorDiscoveryPage];
  assert.deepEqual(
    page.items.map((i) => i.externalId),
    ["dev:article:101", "dev:article:102"],
  );
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
  for (const item of page.items) {
    const out = await h.adapter.extract({
      ...baseInput(config, token, "dev_account"),
      item,
    });
    assert.equal(out.item.contentHash, item.contentHash);
  }
  assert.ok(
    h.fake.requests.every((r) => r.headers["api-key"] === DEFAULT_API_KEY),
  );
  assert.equal(h.closed(), h.opened());
});

test("discoverPages yields the scan page without the internal warnings field", async () => {
  const h = harness({ flavor: "public" });
  const [page] = await collect(
    h.adapter.discoverPages!(baseInput(publicConfig(sel("user:ben")))),
  );
  assert.deepEqual(Object.keys(page!).sort(), [
    "checkpoint",
    "complete",
    "items",
    "reconcileMissing",
  ]);
});

test("an incomplete scan is logged with its fixed notice and does not reconcile", async () => {
  const h = harness({ flavor: "public", limits: { MAX_ITEMS: 1 } });
  const [page] = await collect(
    h.adapter.discoverPages!(baseInput(publicConfig(sel("user:ben")))),
  );
  assert.deepEqual(page!.items, []);
  assert.equal(page!.reconcileMissing, false);
  assert.equal(h.warnings.length, 1);
  assert.ok(JSON.stringify(h.warnings).includes(SCAN_NARROW_WARNING));
  assert.ok(!JSON.stringify(h.warnings).includes("ben"));
});

test("extract skips a vanished article as unreadable", async () => {
  const h = harness({ flavor: "public" });
  await assert.rejects(
    () =>
      h.adapter.extract({
        ...baseInput(publicConfig(sel("user:ben"))),
        item: ITEM_STUB("dev:article:999999"),
      }),
    (error: unknown) =>
      error instanceof ConnectorItemSkipError && error.reason === "unreadable",
  );
  assert.equal(h.closed(), h.opened());
});

test("extract with a malformed externalId is a fixed CONFIG_INVALID", async () => {
  const h = harness({ flavor: "public" });
  const error = await errorOf(
    h.adapter.extract({
      ...baseInput(publicConfig(sel("user:ben"))),
      item: ITEM_STUB("dev:article:1/../2"),
    }),
  );
  assert.equal(error.code, "DEV_CONFIG_INVALID");
  assert.equal(error.statusCode, 400);
  assert.ok(!error.message.includes("1/../2"));
  assert.equal(h.fake.requests.length, 0);
  assert.equal(h.closed(), h.opened());
});

test("a hostile article url crosses the boundary as DEV_LINK_INVALID", async () => {
  const h = harness({
    flavor: "public",
    fake: {
      ...sampleState(),
      articles: [{ id: 1, username: "ben", url: "https://evil.example/ben/x" }],
    },
  });
  const error = await errorOf(
    collect(h.adapter.discoverPages!(baseInput(publicConfig(sel("user:ben"))))),
  );
  assert.equal(error.code, "DEV_LINK_INVALID");
  assert.equal(error.statusCode, 502);
  assert.equal(h.closed(), h.opened());
});

test("a failure crosses the boundary as a fixed-message adapter error without a cause", async () => {
  const h = harness({ flavor: "public", limits: { retryDelayMs: 0 } });
  h.fake.failNext({ status: 500 }, 3);
  const error = await errorOf(
    collect(h.adapter.discoverPages!(baseInput(publicConfig(sel("user:ben"))))),
  );
  assert.equal(error.code, "DEV_BAD_RESPONSE");
  assert.equal(error.statusCode, 502);
  assert.equal(error.message, DEV_ERROR_MESSAGES.BAD_RESPONSE);
  assert.equal(error.cause, undefined);
  assert.equal(h.closed(), h.opened());
});

test("a rejected key during discover is DEV_REAUTH_REQUIRED", async () => {
  const token = credentialToken({
    username: "ben",
    secret: "WrongKeyWrongKeyWrongKey1",
  });
  const h = harness({ flavor: "account" });
  const discovered = await errorOf(
    collect(
      h.adapter.discoverPages!(
        baseInput(accountConfig([]), token, "dev_account"),
      ),
    ),
  );
  assert.equal(discovered.code, "DEV_REAUTH_REQUIRED");
  assert.equal(discovered.statusCode, 422);
  assert.ok(discovered.code.endsWith("_REAUTH_REQUIRED"));
  assert.equal(h.closed(), h.opened());
});

test("a malformed stored credential is DEV_REAUTH_REQUIRED before any scope opens", async () => {
  const h = harness({ flavor: "account" });
  const error = await errorOf(
    collect(
      h.adapter.discoverPages!(
        baseInput(accountConfig([]), "nope", "dev_account"),
      ),
    ),
  );
  assert.equal(error.code, "DEV_REAUTH_REQUIRED");
  assert.equal(h.opened(), 0);
  assert.equal(h.fake.requests.length, 0);
});

test("discover reads the key's own list; the account check belongs to readiness", async () => {
  const h = harness({
    flavor: "account",
    fake: { ...sampleState(), account: "ada" },
  });
  const [page] = await collect(
    h.adapter.discoverPages!(
      baseInput(accountConfig([]), credentialToken(), "dev_account"),
    ),
  );
  // The scan has no account check: me/published is whatever the key owns.
  assert.ok(page!.items.every((i) => i.externalId.startsWith("dev:article:2")));
});

// ---- network discipline ---------------------------------------------------

test("the public flavor never sends an api-key header, whatever it is handed", async () => {
  const h = harness({ flavor: "public" });
  const config = publicConfig(sel("user:ben", "org:acme", "article:101"));
  // Even a stored credential in the token must not reach a public request.
  const token = credentialToken();
  await h.adapter.checkSyncReadiness!(baseInput(config, token));
  const pages = await collect(
    h.adapter.discoverPages!(baseInput(config, token)),
  );
  for (const item of pages[0]!.items) {
    await h.adapter.extract({ ...baseInput(config, token), item });
  }
  assert.ok(h.fake.requests.length > 5);
  assert.deepEqual(KEYED(h), []);
  assert.ok(
    h.fake.requests.every((r) => !JSON.stringify(r).includes(DEFAULT_API_KEY)),
  );
});

test("the account flavor sends the key only in the api-key header, never in a URL", async () => {
  const h = harness({ flavor: "account" });
  const token = credentialToken();
  await h.adapter.checkSyncReadiness!(
    baseInput(accountConfig(sel("article:101")), token, "dev_account"),
  );
  await collect(
    h.adapter.discoverPages!(
      baseInput(accountConfig([]), token, "dev_account"),
    ),
  );
  assert.ok(h.fake.requests.length > 0);
  for (const request of h.fake.requests) {
    assert.equal(request.host, "dev.to");
    assert.equal(request.headers["api-key"], DEFAULT_API_KEY);
    assert.ok(!request.url.includes(DEFAULT_API_KEY));
    assert.equal(request.redirect, "manual");
  }
});

test("each operation opens exactly one fresh scope and a fresh client", async () => {
  // A shared client would run its per-instance request budget dry after two scans.
  const h = harness({
    flavor: "public",
    limits: { MAX_REQUESTS: 4, maxRequests: 4 },
  });
  for (let i = 0; i < 6; i += 1) {
    const [page] = await collect(
      h.adapter.discoverPages!(baseInput(publicConfig(sel("user:ben")))),
    );
    assert.equal(page!.reconcileMissing, true, `scan ${i}`);
  }
  for (let i = 0; i < 6; i += 1) {
    const result = await h.adapter.checkSyncReadiness!(
      baseInput(publicConfig(sel("user:ben"))),
    );
    assert.equal(result.ready, true, `readiness ${i}`);
  }
  assert.equal(h.opened(), 12);
  assert.equal(h.closed(), 12);
  assert.deepEqual(h.warnings, []);
});

test("the scope is closed after a thrown error in every operation", async () => {
  const h = harness({ flavor: "public", limits: { retryDelayMs: 0 } });
  const config = publicConfig(sel("user:ben"));
  h.fake.failNext({ status: 500 }, 3);
  await errorOf(collect(h.adapter.discoverPages!(baseInput(config))));
  h.fake.failNext({ status: 500 }, 3);
  await errorOf(
    h.adapter.extract({
      ...baseInput(config),
      item: ITEM_STUB("dev:article:101"),
    }),
  );
  h.fake.failNext({ status: 500 }, 3);
  await h.adapter.checkSyncReadiness!(baseInput(config));
  assert.equal(h.opened(), 3);
  assert.equal(h.closed(), 3);
});

test("the API key appears in no result, error or log", async () => {
  const h = harness({ flavor: "account", limits: { retryDelayMs: 0 } });
  const token = credentialToken();
  const seen: string[] = [];
  const config = accountConfig([]);
  const pages = await collect(
    h.adapter.discoverPages!(baseInput(config, token, "dev_account")),
  );
  seen.push(JSON.stringify(pages));
  seen.push(
    JSON.stringify(
      await h.adapter.extract({
        ...baseInput(config, token, "dev_account"),
        item: pages[0]!.items[0]!,
      }),
    ),
  );
  seen.push(
    JSON.stringify(
      await h.adapter.checkSyncReadiness!(
        baseInput(config, token, "dev_account"),
      ),
    ),
  );
  h.fake.failNext({ status: 500 }, 3);
  try {
    await collect(
      h.adapter.discoverPages!(baseInput(config, token, "dev_account")),
    );
  } catch (error) {
    seen.push(error instanceof Error ? error.message : String(error));
    seen.push(JSON.stringify(error));
  }
  seen.push(JSON.stringify(h.warnings));
  for (const text of seen) {
    assert.ok(!text.includes(DEFAULT_API_KEY), text.slice(0, 200));
    assert.ok(!text.includes("private.invalid"), text.slice(0, 200));
  }
});

// ---- actions --------------------------------------------------------------

test("an unsupported action is a fixed 400 and opens no scope", async () => {
  const h = harness({ flavor: "public" });
  const error = await errorOf(
    h.adapter.executeAction(actionInput("dev.unknown", {}, publicConfig())),
  );
  assert.equal(error.statusCode, 400);
  assert.equal(error.code, "DEV_UNSUPPORTED_ACTION");
  assert.equal(h.opened(), 0);
});

test("the other flavor's selection action prefix is not accepted", async () => {
  const h = harness({ flavor: "public" });
  const error = await errorOf(
    h.adapter.executeAction(
      actionInput("dev_account.browse", {}, publicConfig()),
    ),
  );
  assert.equal(error.code, "DEV_UNSUPPORTED_ACTION");
  assert.equal(h.opened(), 0);
});

// ---- misc -----------------------------------------------------------------

test("an adapter without a logger still works", async () => {
  const fake = createFakeDev(sampleState());
  const adapter = createDevAdapter({
    flavor: "public",
    publicFetch: () => ({ fetch: fake.fetch, close: async () => undefined }),
    limits: { minRequestGapMs: 0, MAX_ITEMS: 1 },
  });
  const pages = await collect(
    adapter.discoverPages!(baseInput(publicConfig(sel("user:ben")))),
  );
  assert.equal(pages[0]!.reconcileMissing, false);
});
