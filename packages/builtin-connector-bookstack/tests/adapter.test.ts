import assert from "node:assert/strict";
import test from "node:test";
import {
  ConnectorItemSkipError,
  type ConnectorActionInput,
  type ConnectorAdapter,
  type ConnectorDiscoverInput,
  type ConnectorDiscoveryPage,
  type ConnectorExtractInput,
  type ConnectorItem,
} from "@sourceweft/contracts";
import type { ConnectorPublicFetchScope } from "@sourceweft/contracts/capability-host-services";
import {
  createBookstackAdapter,
  type BookstackAdapterLimits,
} from "../src/adapter";
import { BookstackAdapterError, mapBookstackError } from "../src/adapter-error";
import { BOOKSTACK_ERROR_MESSAGES, BookstackError } from "../src/errors";
import { bookstackCredentialIdentity } from "../src/identity";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
  type FakeBookstackOptions,
} from "./helpers/fake-bookstack";
import { hostLikeScope } from "./helpers/host-scope";

const SITE = "https://docs.example";
const ID = DEFAULT_TOKEN_ID;
const SECRET = DEFAULT_TOKEN_SECRET;
const WRONG_ID = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WRONG_SECRET = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const token = (username = ID, secret = SECRET) =>
  JSON.stringify({ username, secret });
const wrongToken = () => token(WRONG_ID, WRONG_SECRET);
const config = (items: unknown[] = []): Record<string, unknown> => ({
  siteUrl: SITE,
  items,
});

type Logged = { message: string; meta: Record<string, unknown> | undefined };

type Harness = {
  adapter: ConnectorAdapter;
  fake: FakeBookstack;
  scopes: { opened: number; closed: number };
  logs: Logged[];
};

function harness(
  options: {
    fake?: Partial<FakeBookstackOptions>;
    state?: ReturnType<typeof sampleState>;
    limits?: BookstackAdapterLimits;
    now?: () => number;
    wrapScope?: (fake: FakeBookstack) => ConnectorPublicFetchScope;
  } = {},
): Harness {
  const fake = createFakeBookstack({
    siteBase: SITE,
    ...(options.state ?? sampleState()),
    ...options.fake,
  });
  const scopes = { opened: 0, closed: 0 };
  const logs: Logged[] = [];
  const adapter = createBookstackAdapter({
    credentialedFetch: () => {
      scopes.opened += 1;
      const inner =
        options.wrapScope?.(fake) ??
        ({ fetch: fake.fetch, close: async () => undefined } as const);
      return {
        fetch: inner.fetch,
        close: async () => {
          scopes.closed += 1;
          await inner.close();
        },
      };
    },
    logger: {
      warn: (message, meta) => logs.push({ message, meta }),
    },
    now: options.now,
    limits: {
      minRequestGapMs: 0,
      maxRetryDelayMs: 0,
      retryDelayMs: 0,
      ...options.limits,
    },
  });
  return { adapter, fake, scopes, logs };
}

const base = {
  teamId: "t",
  workspaceId: "w",
  connectorId: "c",
  connectorType: "bookstack",
} as const;

const discoverInput = (
  items: unknown[] = [],
  accessToken = token(),
  cfg: Record<string, unknown> = config(items),
): ConnectorDiscoverInput => ({ ...base, config: cfg, accessToken });

const actionInput = (
  actionType: string,
  request: Record<string, unknown>,
  accessToken = token(),
  cfg: Record<string, unknown> = config(),
): ConnectorActionInput => ({
  ...base,
  actionType,
  request,
  config: cfg,
  accessToken,
  idempotencyKey: "k",
});

async function collect(
  adapter: ConnectorAdapter,
  input: ConnectorDiscoverInput,
): Promise<ConnectorItem[]> {
  const out: ConnectorItem[] = [];
  for await (const item of adapter.discover(input)) out.push(item);
  return out;
}

async function collectPages(
  adapter: ConnectorAdapter,
  input: ConnectorDiscoverInput,
): Promise<ConnectorDiscoveryPage[]> {
  const out: ConnectorDiscoveryPage[] = [];
  for await (const page of adapter.discoverPages!(input)) out.push(page);
  return out;
}

async function adapterError(
  promise: Promise<unknown>,
): Promise<BookstackAdapterError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackAdapterError, String(error));
    return error;
  }
  assert.fail("expected a BookstackAdapterError");
}

function jsonReplacer(_key: string, value: unknown): unknown {
  return value instanceof Error
    ? { ...value, name: value.name, message: value.message }
    : value;
}

function assertNoToken(value: unknown): void {
  const text =
    typeof value === "string" ? value : JSON.stringify(value, jsonReplacer);
  for (const secret of [ID, SECRET, WRONG_ID, WRONG_SECRET]) {
    assert.ok(!text.includes(secret), "the token must not appear");
  }
}

// ------------------------------------------------------------ identity

test("the adapter identifies itself and has no OAuth or webhook surface", () => {
  const { adapter } = harness();
  assert.equal(adapter.capabilityId, "sourceweft/bookstack");
  const manifest = adapter.getManifest();
  assert.equal(manifest.type, "bookstack");
  assert.deepEqual(manifest.auth, { kind: "credential", scheme: "api_key" });
  assert.equal(typeof adapter.credentialIdentity, "function");
  for (const absent of [
    "exchangeOAuthCode",
    "refreshOAuthToken",
    "credentialFlow",
    "startAuthorization",
    "finishAuthorization",
    "revokeAuthorization",
    "verifyWebhook",
    "parseWebhookEvent",
    "mapWebhookEventToSyncTargets",
  ] as const) {
    assert.equal(absent in adapter, false, absent);
  }
});

test("the credential identity follows the site and survives a token rotation", () => {
  const { adapter } = harness();
  const identity = adapter.credentialIdentity!;
  const credential = { username: ID, secret: SECRET };
  const a = identity(config(), credential);
  assert.equal(a, bookstackCredentialIdentity(config(), credential));
  // A rotated token (new id and new secret) and another selection keep it.
  assert.equal(
    identity(config([{ id: "book:1", kind: "book" }]), {
      username: WRONG_ID,
      secret: WRONG_SECRET,
    }),
    a,
  );
  assert.notEqual(
    identity({ siteUrl: "https://other.example", items: [] }, credential),
    a,
  );
  assert.ok(!a.includes(ID) && !a.includes(SECRET));
});

test("an unusable site address in the identity is a 400 adapter error", () => {
  const { adapter } = harness();
  assert.throws(
    () =>
      adapter.credentialIdentity!(
        { siteUrl: "https://localhost" },
        { username: ID, secret: SECRET },
      ),
    (error: unknown) => {
      assert.ok(error instanceof BookstackAdapterError);
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "BOOKSTACK_SITE_URL_INVALID");
      return true;
    },
  );
});

test("a credential missing its username or secret is rejected without being echoed", () => {
  const { adapter } = harness();
  for (const credential of [
    { username: "", secret: SECRET },
    { username: ID, secret: "" },
    { username: undefined, secret: SECRET },
    { username: ID, secret: undefined },
  ]) {
    assert.throws(
      () =>
        adapter.credentialIdentity!(
          config(),
          credential as unknown as { username: string; secret: string },
        ),
      (error: unknown) => {
        assert.ok(error instanceof BookstackAdapterError);
        assert.equal(error.code, "BOOKSTACK_REAUTH_REQUIRED");
        assertNoToken(error);
        return true;
      },
    );
  }
});

// ----------------------------------------------------------- readiness

test("readiness is ready for a BookStack site and a good token, with an empty selection", async () => {
  const { adapter, fake, scopes } = harness();
  const result = await adapter.checkSyncReadiness!(discoverInput());
  assert.deepEqual(result, { ready: true });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0]!.path, "/api/books");
  assert.equal(fake.requests[0]!.query.count, "1");
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
});

test("readiness is ready with a selection and reads nothing but the probe", async () => {
  const { adapter, fake } = harness();
  const result = await adapter.checkSyncReadiness!(
    discoverInput([
      { id: "book:1", kind: "book" },
      { id: "chapter:10", kind: "chapter" },
      { id: "page:100", kind: "page" },
    ]),
  );
  assert.equal(result.ready, true);
  assert.equal(fake.requests.length, 1);
});

test("a wrong token is not ready and asks to reconnect", async () => {
  const { adapter, logs } = harness();
  const result = await adapter.checkSyncReadiness!(
    discoverInput([], wrongToken()),
  );
  assert.equal(result.ready, false);
  assert.equal(result.reason, "reauth_required");
  assert.equal(result.message, BOOKSTACK_ERROR_MESSAGES.BAD_CREDENTIALS);
  assertNoToken(result);
  assertNoToken(logs);
});

test("a token whose user lacks API access is not ready, with its own reason and no reconnect", async () => {
  const { adapter } = harness({ fake: { apiAccess: false } });
  const result = await adapter.checkSyncReadiness!(discoverInput());
  assert.equal(result.ready, false);
  assert.equal(result.reason, "no_api_access");
  assert.notEqual(result.reason, "reauth_required");
  assert.equal(result.message, BOOKSTACK_ERROR_MESSAGES.NO_API_ACCESS);
});

test("a malformed stored credential is a reconnect condition before any request", async () => {
  const { adapter, fake, scopes } = harness();
  for (const accessToken of [
    "nope",
    "{}",
    JSON.stringify({ secret: SECRET }),
    JSON.stringify({ username: ID }),
    JSON.stringify({ username: "", secret: SECRET }),
    JSON.stringify({ username: ID, secret: "" }),
  ]) {
    const result = await adapter.checkSyncReadiness!(
      discoverInput([], accessToken),
    );
    assert.equal(result.reason, "reauth_required");
    assertNoToken(result);
  }
  assert.equal(fake.requests.length, 0);
  assert.equal(scopes.opened, 0);
});

test("a site that is not BookStack is not ready (HTML 200 and 404)", async () => {
  for (const notBookstack of ["html", "not-found"] as const) {
    const { adapter } = harness({ fake: { notBookstack } });
    const result = await adapter.checkSyncReadiness!(discoverInput());
    assert.equal(result.ready, false, notBookstack);
    assert.equal(result.reason, "not_a_bookstack_site", notBookstack);
    assert.equal(result.message, BOOKSTACK_ERROR_MESSAGES.NOT_A_BOOKSTACK_SITE);
  }
});

test("a redirect is not ready (blocked endpoint) and is not followed", async () => {
  const { adapter, fake } = harness();
  fake.redirectNext(`https://evil.example/?t=${SECRET}`, 5, 302);
  const result = await adapter.checkSyncReadiness!(discoverInput());
  assert.equal(result.ready, false);
  assert.equal(result.reason, "blocked_endpoint");
  assert.equal(fake.requests.length, 1);
  assert.ok(fake.requests.every((r) => r.host === "docs.example"));
  assertNoToken(result);
});

test("readiness names rate limiting, an unreachable site and a bad answer", async () => {
  {
    const h = harness();
    h.fake.rateLimitNext(0, 10);
    const r = await h.adapter.checkSyncReadiness!(discoverInput());
    assert.equal(r.reason, "rate_limited");
  }
  {
    const h = harness();
    h.fake.failNext({ networkError: true }, 10);
    const r = await h.adapter.checkSyncReadiness!(discoverInput());
    assert.equal(r.reason, "unreachable");
  }
  {
    const h = harness();
    h.fake.failNext({ status: 418 });
    const r = await h.adapter.checkSyncReadiness!(discoverInput());
    assert.equal(r.reason, "unreachable");
  }
});

test("readiness reports an invalid configuration without opening a scope", async () => {
  const { adapter, scopes, fake } = harness();
  for (const cfg of [
    { siteUrl: "http://docs.example", items: [] },
    { siteUrl: "https://localhost", items: [] },
    { items: [] },
    { siteUrl: SITE, items: "all" },
    { siteUrl: SITE, items: [null] },
    // The kind must be the id's own prefix.
    { siteUrl: SITE, items: [{ id: "book:1", kind: "page" }] },
    { siteUrl: SITE, items: [{ id: "page:1", kind: "chapter" }] },
    { siteUrl: SITE, items: [{ id: "chapter:1", kind: "book" }] },
    { siteUrl: SITE, items: [{ id: "book:0", kind: "book" }] },
    { siteUrl: SITE, items: [{ id: "book:012", kind: "book" }] },
    { siteUrl: SITE, items: [{ id: "shelf:1", kind: "shelf" }] },
    { siteUrl: SITE, items: [{ id: "book:1", kind: "other" }] },
    {
      siteUrl: SITE,
      items: [
        { id: "book:1", kind: "book" },
        { id: "book:1", kind: "book" },
      ],
    },
    {
      siteUrl: SITE,
      items: Array.from({ length: 501 }, (_, i) => ({
        id: `page:${i + 1}`,
        kind: "page",
      })),
    },
  ]) {
    const result = await adapter.checkSyncReadiness!(
      discoverInput([], token(), cfg),
    );
    assert.equal(result.ready, false, JSON.stringify(cfg).slice(0, 80));
    assert.equal(result.reason, "config_invalid");
    assert.ok(!(result.message ?? "").includes("docs.example"));
  }
  assert.equal(scopes.opened, 0);
  assert.equal(fake.requests.length, 0);
});

test("readiness closes its scope after a failure too", async () => {
  const { adapter, scopes } = harness({ fake: { notBookstack: "html" } });
  await adapter.checkSyncReadiness!(discoverInput());
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
});

// ---------------------------------------------------- discover / extract

test("discover yields the readable pages and no draft", async () => {
  const { adapter, logs, scopes } = harness();
  const items = await collect(adapter, discoverInput());
  assert.deepEqual(
    items.map((i) => i.externalId),
    [
      "bookstack:page:100",
      "bookstack:page:101",
      "bookstack:page:102",
      "bookstack:page:103",
    ],
  );
  assert.equal(items[0]!.mimeType, "text/markdown");
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
  assert.deepEqual(logs, []);
});

test("discoverPages yields exactly one authoritative page without warnings", async () => {
  const { adapter } = harness();
  const pages = await collectPages(adapter, discoverInput());
  assert.equal(pages.length, 1);
  const page = pages[0]!;
  assert.equal(page.complete, true);
  assert.equal(page.reconcileMissing, true);
  assert.equal(page.checkpoint, null);
  assert.equal(page.items.length, 4);
  assert.equal("warnings" in page, false);
  assert.deepEqual(Object.keys(page).sort(), [
    "checkpoint",
    "complete",
    "items",
    "reconcileMissing",
  ]);
});

test("an incomplete scan is logged, yields an empty non-reconciling page and succeeds", async () => {
  const { adapter, logs } = harness({ limits: { MAX_ITEMS: 1 } });
  const pages = await collectPages(adapter, discoverInput());
  assert.equal(pages[0]!.reconcileMissing, false);
  assert.deepEqual(pages[0]!.items, []);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.message, "bookstack_scan_warning");
  assert.match(String(logs[0]!.meta?.warning), /Narrow your selection/);
  assertNoToken(logs);
});

test("discover honours the selection (a book, a chapter, a page)", async () => {
  const { adapter } = harness();
  const ids = async (items: unknown[]) =>
    (await collect(adapter, discoverInput(items))).map((i) => i.externalId);
  assert.deepEqual(await ids([{ id: "book:2", kind: "book" }]), [
    "bookstack:page:103",
  ]);
  assert.deepEqual(await ids([{ id: "chapter:10", kind: "chapter" }]), [
    "bookstack:page:100",
    "bookstack:page:101",
  ]);
  assert.deepEqual(await ids([{ id: "page:102", kind: "page" }]), [
    "bookstack:page:102",
  ]);
});

test("extract round-trips an item with the scan's hash", async () => {
  const { adapter } = harness();
  const [item] = await collect(adapter, discoverInput());
  const input: ConnectorExtractInput = { ...discoverInput(), item: item! };
  const out = (await adapter.extract(input)) as {
    item: ConnectorItem;
    contentText: string;
  };
  assert.equal(out.item.externalId, item!.externalId);
  assert.equal(out.item.contentHash, item!.contentHash);
  assert.match(out.contentText, /^# /);
});

test("extract skips a draft or a missing page as unreadable and closes the scope", async () => {
  const { adapter, scopes } = harness();
  const [item] = await collect(adapter, discoverInput());
  for (const id of ["bookstack:page:104", "bookstack:page:9999"]) {
    await assert.rejects(
      adapter.extract({
        ...discoverInput(),
        item: { ...item!, externalId: id },
      }),
      (error: unknown) => {
        assert.ok(error instanceof ConnectorItemSkipError);
        assert.equal(error.reason, "unreadable");
        return true;
      },
    );
  }
  // The discovery and the two extractions each opened and closed a scope.
  assert.deepEqual(scopes, { opened: 3, closed: 3 });
});

test("an extract failure crosses the boundary as a fixed adapter error", async () => {
  const { adapter } = harness();
  const [item] = await collect(adapter, discoverInput());
  const error = await adapterError(
    adapter.extract({
      ...discoverInput([], wrongToken()),
      item: item!,
    }),
  );
  assert.equal(error.statusCode, 422);
  assert.equal(error.code, "BOOKSTACK_REAUTH_REQUIRED");
  assert.ok(error.code.endsWith("_REAUTH_REQUIRED"));
  assert.equal(error.cause, undefined);
  assertNoToken(error);
});

// -------------------------------------------------------- error mapping

test("every BookStack error crosses as a prefixed fixed adapter error; a bad token is a reauth", () => {
  const codes = Object.keys(BOOKSTACK_ERROR_MESSAGES) as Array<
    keyof typeof BOOKSTACK_ERROR_MESSAGES
  >;
  for (const code of codes) {
    const source = new BookstackError(code);
    try {
      mapBookstackError(source);
      assert.fail("must throw");
    } catch (error) {
      assert.ok(error instanceof BookstackAdapterError);
      assert.equal(error.cause, undefined);
      if (code === "BAD_CREDENTIALS") {
        assert.equal(error.statusCode, 422);
        assert.equal(error.code, "BOOKSTACK_REAUTH_REQUIRED");
        assert.equal(error.message, BOOKSTACK_ERROR_MESSAGES.BAD_CREDENTIALS);
      } else {
        assert.equal(error.statusCode, source.status);
        assert.equal(error.code, `BOOKSTACK_${code}`);
        assert.equal(error.message, source.message);
      }
    }
  }
  assert.equal(
    new BookstackError("NO_API_ACCESS").code.endsWith("_REAUTH_REQUIRED"),
    false,
  );
  const other = new Error("boom");
  assert.throws(
    () => mapBookstackError(other),
    (error: unknown) => error === other,
  );
});

test("a user without API access maps to a non-reauth adapter error", async () => {
  const { adapter } = harness({ fake: { apiAccess: false } });
  const error = await adapterError(collect(adapter, discoverInput()));
  assert.equal(error.code, "BOOKSTACK_NO_API_ACCESS");
  assert.equal(error.statusCode, 403);
  assert.ok(!error.code.endsWith("_REAUTH_REQUIRED"));
});

test("discovery maps a BookStack failure and closes the scope", async () => {
  // A list route that answers 404 is a bad answer, not an empty list; the
  // first request of a scan is the one that may still say it is not BookStack.
  const expected = {
    html: "BOOKSTACK_NOT_A_BOOKSTACK_SITE",
    "not-found": "BOOKSTACK_NOT_A_BOOKSTACK_SITE",
  } as const;
  for (const notBookstack of ["html", "not-found"] as const) {
    const { adapter, scopes } = harness({ fake: { notBookstack } });
    const error = await adapterError(collect(adapter, discoverInput()));
    assert.equal(error.code, expected[notBookstack]);
    assert.equal(error.statusCode, 422);
    assert.deepEqual(scopes, { opened: 1, closed: 1 });
  }
  const { adapter, scopes } = harness();
  const error = await adapterError(
    collectPages(adapter, discoverInput([], wrongToken())),
  );
  assert.equal(error.code, "BOOKSTACK_REAUTH_REQUIRED");
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
});

test("a consumer that stops early still closes the scope", async () => {
  const { adapter, scopes } = harness();
  for await (const _item of adapter.discover(discoverInput())) break;
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
  for await (const _page of adapter.discoverPages!(discoverInput())) break;
  assert.deepEqual(scopes, { opened: 2, closed: 2 });
});

test("an invalid configuration is a 400 adapter error and opens no scope", async () => {
  const { adapter, scopes, fake } = harness();
  const cfg = { siteUrl: SITE, items: [{ id: "book:1", kind: "page" }] };
  const e1 = await adapterError(
    collect(adapter, discoverInput([], token(), cfg)),
  );
  assert.equal(e1.code, "BOOKSTACK_CONFIG_INVALID");
  assert.equal(e1.statusCode, 400);
  const [item] = await collect(adapter, discoverInput());
  const e2 = await adapterError(
    adapter.extract({ ...discoverInput([], token(), cfg), item: item! }),
  );
  assert.equal(e2.code, "BOOKSTACK_CONFIG_INVALID");
  const e3 = await adapterError(
    adapter.executeAction(actionInput("bookstack.browse", {}, token(), cfg)),
  );
  assert.equal(e3.code, "BOOKSTACK_CONFIG_INVALID");
  const badSite = await adapterError(
    collect(
      adapter,
      discoverInput([], token(), { siteUrl: "http://docs.example", items: [] }),
    ),
  );
  assert.equal(badSite.code, "BOOKSTACK_SITE_URL_INVALID");
  assert.equal(badSite.statusCode, 400);
  // Only the one good discovery above opened a scope.
  assert.equal(scopes.opened, 1);
  assert.equal(scopes.closed, 1);
  assert.ok(fake.requests.every((r) => r.path.startsWith("/api/")));
});

// ------------------------------------------------------------- actions

test("browse, search and describe run through executeAction", async () => {
  const { adapter, scopes } = harness();
  const browse = await adapter.executeAction(
    actionInput("bookstack.browse", {}),
  );
  const entries = (browse.result as { entries: Array<{ id: string }> }).entries;
  assert.deepEqual(
    entries.map((e) => e.id),
    ["book:1", "book:2"],
  );

  const book = await adapter.executeAction(
    actionInput("bookstack.browse", { containerId: "book:1" }),
  );
  assert.deepEqual(
    (book.result as { entries: Array<{ id: string }> }).entries.map(
      (e) => e.id,
    ),
    ["chapter:10", "page:102"],
  );

  const search = await adapter.executeAction(
    actionInput("bookstack.search", { query: "Over" }),
  );
  assert.deepEqual(
    (search.result as { entries: Array<{ id: string }> }).entries.map(
      (e) => e.id,
    ),
    ["page:102"],
  );

  const describe = await adapter.executeAction(
    actionInput("bookstack.describe", {
      ids: ["book:1", "chapter:10", "page:9999"],
    }),
  );
  assert.deepEqual(
    (
      describe.result as { items: Array<{ id: string; name: string | null }> }
    ).items.map((i) => [i.id, i.name]),
    [
      ["book:1", "Handbook"],
      ["chapter:10", "Basics"],
    ],
  );
  assert.deepEqual(scopes, { opened: 4, closed: 4 });
});

test("a page or malformed container is a fixed CONFIG_INVALID, with no request and a closed scope", async () => {
  const { adapter, fake, scopes } = harness();
  for (const containerId of ["page:100", "garbage", "book:0", "chapter:", 7]) {
    const error = await adapterError(
      adapter.executeAction(actionInput("bookstack.browse", { containerId })),
    );
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "BOOKSTACK_CONFIG_INVALID");
    assert.equal(error.message, BOOKSTACK_ERROR_MESSAGES.CONFIG_INVALID);
  }
  assert.equal(fake.requests.length, 0);
  assert.equal(scopes.opened, scopes.closed);
});

test("an unsupported action and a bad request are fixed 400 errors", async () => {
  const { adapter } = harness();
  const unsupported = await adapterError(
    adapter.executeAction(actionInput("bookstack.publish", {})),
  );
  assert.equal(unsupported.statusCode, 400);
  assert.equal(unsupported.code, "BOOKSTACK_UNSUPPORTED_ACTION");
  const bad = await adapterError(
    adapter.executeAction(actionInput("bookstack.search", { query: "" })),
  );
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.code, "BOOKSTACK_INVALID_REQUEST");
});

test("an action failure is mapped, and the scope is closed after a thrown error", async () => {
  const { adapter, scopes } = harness();
  const error = await adapterError(
    adapter.executeAction(actionInput("bookstack.browse", {}, wrongToken())),
  );
  assert.equal(error.code, "BOOKSTACK_REAUTH_REQUIRED");
  assert.deepEqual(scopes, { opened: 1, closed: 1 });
  await adapterError(
    adapter.executeAction(actionInput("bookstack.describe", { ids: [] })),
  );
  assert.deepEqual(scopes, { opened: 2, closed: 2 });
});

test("a selection action and readiness stop at the action deadline", async () => {
  const limits: BookstackAdapterLimits = { ACTION_DEADLINE_MS: 25 };
  const a = harness({ limits });
  a.fake.failNext({ hang: true }, 10);
  const error = await adapterError(
    a.adapter.executeAction(actionInput("bookstack.browse", {})),
  );
  assert.equal(error.code, "BOOKSTACK_SITE_UNREACHABLE");
  assert.deepEqual(a.scopes, { opened: 1, closed: 1 });

  const b = harness({ limits });
  b.fake.failNext({ hang: true }, 10);
  const result = await b.adapter.checkSyncReadiness!(discoverInput());
  assert.equal(result.ready, false);
  assert.equal(result.reason, "unreachable");
  assert.deepEqual(b.scopes, { opened: 1, closed: 1 });
});

test("the injected clock bounds a multi-request action", async () => {
  let clock = 0;
  const h = harness({
    // Every look at the clock costs half a deadline.
    now: () => {
      clock += 30_000;
      return clock;
    },
  });
  const error = await adapterError(
    h.adapter.executeAction(
      actionInput("bookstack.describe", { ids: ["book:1", "chapter:10"] }),
    ),
  );
  assert.equal(error.code, "BOOKSTACK_SITE_UNREACHABLE");
  assert.deepEqual(h.scopes, { opened: 1, closed: 1 });
});

// --------------------------------------------------------- the network

test("every request is a manual-redirect GET to the site's own origin, with the token in the header only", async () => {
  const { adapter, fake } = harness();
  await adapter.checkSyncReadiness!(discoverInput());
  await collect(adapter, discoverInput());
  const [item] = await collect(adapter, discoverInput());
  await adapter.extract({ ...discoverInput(), item: item! });
  await adapter.executeAction(actionInput("bookstack.browse", {}));
  await adapter.executeAction(actionInput("bookstack.search", { query: "a" }));
  await adapter.executeAction(
    actionInput("bookstack.describe", { ids: ["page:100"] }),
  );
  assert.ok(fake.requests.length > 8);
  for (const request of fake.requests) {
    assert.equal(request.method, "GET");
    assert.equal(request.host, "docs.example");
    assert.equal(request.redirect, "manual");
    // The operation's own signal reaches the client, so an abort cancels the
    // request in flight.
    assert.ok(request.initKeys.includes("signal"), "signal");
    assert.ok(request.path.startsWith("/api/"));
    assert.ok(!request.path.endsWith("/"));
    assert.equal(request.headers.authorization, `Token ${ID}:${SECRET}`);
    assert.ok(!request.url.includes(ID));
    assert.ok(!request.url.includes(SECRET));
  }
});

test("the token reaches no result, error or log line", async () => {
  const h = harness();
  const everything: unknown[] = [];
  everything.push(await h.adapter.checkSyncReadiness!(discoverInput()));
  everything.push(await collectPages(h.adapter, discoverInput()));
  const [item] = await collect(h.adapter, discoverInput());
  everything.push(await h.adapter.extract({ ...discoverInput(), item: item! }));
  everything.push(
    await h.adapter.executeAction(
      actionInput("bookstack.search", { query: "a" }),
    ),
  );
  everything.push(
    await adapterError(
      h.adapter.executeAction(
        actionInput("bookstack.browse", {}, wrongToken()),
      ),
    ),
  );
  everything.push(h.logs);
  assertNoToken(everything);
});

// ----------------------------------------- host-shaped scope: redirects

test("a cross-origin redirect through a host-shaped scope is BLOCKED_ENDPOINT, once, and the token goes nowhere else", async () => {
  const h = harness({
    wrapScope: (fake) => hostLikeScope(fake.fetch),
  });
  h.fake.redirectNext(`https://evil.example/steal?t=${SECRET}`, 20, 301);

  const readiness = await h.adapter.checkSyncReadiness!(discoverInput());
  assert.equal(readiness.ready, false);
  assert.equal(readiness.reason, "blocked_endpoint");
  assert.equal(readiness.message, BOOKSTACK_ERROR_MESSAGES.BLOCKED_ENDPOINT);
  // Not retried: the policy refusal is final.
  assert.equal(h.fake.requests.length, 1);

  const error = await adapterError(collect(h.adapter, discoverInput()));
  assert.equal(error.code, "BOOKSTACK_BLOCKED_ENDPOINT");
  assert.equal(error.statusCode, 422);
  assert.equal(error.cause, undefined);
  assertNoToken(error);
  assert.equal(h.fake.requests.length, 2);

  const action = await adapterError(
    h.adapter.executeAction(actionInput("bookstack.browse", {})),
  );
  assert.equal(action.code, "BOOKSTACK_BLOCKED_ENDPOINT");

  // The target was never contacted, with or without the token.
  assert.ok(h.fake.requests.every((r) => r.host === "docs.example"));
  assert.equal(h.scopes.opened, h.scopes.closed);
  assertNoToken(h.logs);
});

test("a same-origin redirect through a host-shaped scope is also BLOCKED_ENDPOINT", async () => {
  const h = harness({
    wrapScope: (fake) => hostLikeScope(fake.fetch),
  });
  h.fake.redirectNext(`${SITE}/elsewhere?t=${SECRET}`, 5, 302);
  const readiness = await h.adapter.checkSyncReadiness!(discoverInput());
  assert.equal(readiness.reason, "blocked_endpoint");
  assert.equal(h.fake.requests.length, 1);
});

test("a host-shaped scope that denies a plain-http redirect target maps it the same way", async () => {
  const h = harness({
    wrapScope: (fake) => hostLikeScope(fake.fetch),
  });
  h.fake.redirectNext(`http://docs.example/x?t=${SECRET}`, 5, 307);
  const readiness = await h.adapter.checkSyncReadiness!(discoverInput());
  assert.equal(readiness.reason, "blocked_endpoint");
});
