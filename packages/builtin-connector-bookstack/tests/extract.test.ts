import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorItemSkipError } from "@sourceweft/contracts";
import { createBookstackClient, type ClientLimits } from "../src/client";
import { extractBookstackPage } from "../src/extract";
import { BookstackError, type BookstackErrorCode } from "../src/errors";
import { scanSite } from "../src/scan";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
  type FakeBookstackOptions,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";

function harness(
  state: Partial<FakeBookstackOptions> = sampleState(),
  clientLimits: Partial<ClientLimits> = {},
) {
  const fake = createFakeBookstack({ siteBase: SITE, ...state });
  const client = createBookstackClient({
    fetch: fake.fetch,
    siteBase: SITE,
    tokenId: DEFAULT_TOKEN_ID,
    tokenSecret: DEFAULT_TOKEN_SECRET,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0, ...clientLimits },
  });
  return {
    fake,
    client,
    extract: (externalId: string, extra: { maxChars?: number } = {}) =>
      extractBookstackPage({ client, externalId, siteBase: SITE, ...extra }),
    scan: () => scanSite({ client, items: [], siteBase: SITE }),
  };
}

async function codeOf(promise: Promise<unknown>): Promise<BookstackErrorCode> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    assert.ok(!error.message.includes(DEFAULT_TOKEN_SECRET));
    assert.ok(!error.message.includes(DEFAULT_TOKEN_ID));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

async function assertSkipped(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ConnectorItemSkipError, String(error));
    assert.equal(error.reason, "unreadable");
    return true;
  });
}

const isPath = (path: string) => (r: { path: string }) => r.path === path;

function withBody() {
  const state = sampleState();
  const intro = state.pages.find((p) => p.id === 100)!;
  intro.html = "<p>Welcome to the <strong>handbook</strong>.</p>";
  intro.created_at = "2025-12-01T08:00:00.000000Z";
  intro.updated_at = "2026-01-02T09:30:00.000000Z";
  return state;
}

test("a page in a chapter: the extract hash equals the scan hash", async () => {
  const { extract, scan } = harness();
  const scanned = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:100",
  );
  assert.ok(scanned);
  const out = await extract("bookstack:page:100");
  assert.equal(out.item.contentHash, scanned.contentHash);
  assert.deepEqual(out.item.metadata?.chapterName, "Basics");
});

test("a page directly in a book: the extract hash equals the scan hash", async () => {
  const { extract, scan, fake } = harness();
  const scanned = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:102",
  );
  assert.ok(scanned);
  const before = fake.requests.length;
  const out = await extract("bookstack:page:102");
  assert.equal(out.item.contentHash, scanned.contentHash);
  assert.deepEqual(
    fake.requests.slice(before).map((r) => r.path),
    ["/api/pages/102", "/api/books/1"],
    "no chapter request for a page without a chapter",
  );
});

test("the item equals the scan's item for an unchanged page", async () => {
  const { extract, scan } = harness();
  const scanned = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:101",
  );
  const out = await extract("bookstack:page:101");
  assert.deepEqual(out.item, { ...scanned, metadata: out.item.metadata });
  assert.equal(
    out.item.externalUri,
    "https://docs.example/books/handbook/page/setup",
  );
});

test("the Markdown has the heading, the metadata and the body", async () => {
  const { extract } = harness(withBody());
  const out = await extract("bookstack:page:100");
  assert.ok("contentText" in out);
  assert.equal(out.contentText, out.markdown);
  const text = out.contentText;
  assert.match(text, /^# Intro\n/);
  assert.match(text, /- Book: Handbook/);
  assert.match(text, /- Chapter: Basics/);
  assert.match(text, /- Tags: audience: everyone/);
  assert.match(text, /- Created: 2025-12-01T08:00:00.000Z/);
  assert.match(text, /- Updated: 2026-01-02T09:30:00.000Z/);
  assert.match(
    text,
    /- URL: https:\/\/docs\.example\/books\/handbook\/page\/intro/,
  );
  assert.match(text, /Welcome to the \*\*handbook\*\*\./);
  assert.deepEqual(out.item.metadata?.tags, [
    { name: "audience", value: "everyone" },
  ]);
});

test("the API markdown field is never used", async () => {
  const state = withBody();
  state.pages.find((p) => p.id === 100)!.markdown = "SECRET-MARKDOWN-FIELD";
  const out = await harness(state).extract("bookstack:page:100");
  assert.ok("contentText" in out);
  assert.ok(!out.contentText.includes("SECRET-MARKDOWN-FIELD"));
});

test("maxChars bounds the Markdown", async () => {
  const state = withBody();
  state.pages.find((p) => p.id === 100)!.html = `<p>${"word ".repeat(500)}</p>`;
  const out = await harness(state).extract("bookstack:page:100", {
    maxChars: 300,
  });
  assert.ok("contentText" in out);
  assert.ok(out.contentText.length <= 300);
  assert.match(out.contentText, /\[Content truncated\]$/);
});

test("a deleted page is skipped as unreadable", async () => {
  await assertSkipped(harness().extract("bookstack:page:999"));
});

test("a page the token cannot see (404) is skipped as unreadable", async () => {
  const state = sampleState();
  state.pages.find((p) => p.id === 101)!.visible = false;
  await assertSkipped(harness(state).extract("bookstack:page:101"));
});

test("a page answering 403 is skipped as unreadable", async () => {
  const { fake, extract } = harness();
  fake.failNext({ status: 403 }, 1, isPath("/api/pages/100"));
  await assertSkipped(extract("bookstack:page:100"));
});

test("a draft is skipped as unreadable", async () => {
  await assertSkipped(harness().extract("bookstack:page:104"));
});

test("a book that is gone or unreadable skips the page", async () => {
  for (const status of [404, 403]) {
    const { fake, extract } = harness();
    fake.failNext({ status }, 1, isPath("/api/books/1"));
    await assertSkipped(extract("bookstack:page:100"));
  }
});

test("a chapter that is gone or unreadable skips the page", async () => {
  for (const status of [404, 403]) {
    const { fake, extract } = harness();
    fake.failNext({ status }, 1, isPath("/api/chapters/10"));
    await assertSkipped(extract("bookstack:page:100"));
  }
});

test("a page edited between scan and extract returns the new hash", async () => {
  const { fake, extract, scan } = harness();
  const before = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:100",
  )!;
  fake.state.pages.find((p) => p.id === 100)!.updated_at =
    "2026-06-01T00:00:00.000000Z";
  const out = await extract("bookstack:page:100");
  assert.notEqual(out.item.contentHash, before.contentHash);
  const after = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:100",
  )!;
  assert.equal(out.item.contentHash, after.contentHash);
});

test("a renamed book or chapter changes the hash, as in the scan", async () => {
  const { fake, extract, scan } = harness();
  fake.state.chapters.find((c) => c.id === 10)!.name = "Renamed";
  const out = await extract("bookstack:page:100");
  const scanned = (await scan()).items.find(
    (i) => i.externalId === "bookstack:page:100",
  )!;
  assert.equal(out.item.contentHash, scanned.contentHash);
});

test("a bad externalId is CONFIG_INVALID and nothing is sent", async () => {
  const bad: unknown[] = [
    "",
    "bookstack:page:0",
    "bookstack:page:01",
    "bookstack:page:-1",
    "bookstack:page:1.5",
    "bookstack:page:12345678901",
    "bookstack:page:1 ",
    "bookstack:page:1\n",
    "bookstack:book:1",
    "BOOKSTACK:page:1",
    "ghost:post:abcdefabcdefabcdefabcdef",
    "100",
    null,
    undefined,
    100,
  ];
  for (const externalId of bad) {
    const { fake, extract } = harness();
    assert.equal(
      await codeOf(extract(externalId as string)),
      "CONFIG_INVALID",
      String(externalId),
    );
    assert.equal(fake.requests.length, 0, String(externalId));
  }
});

test("a ten-digit id is accepted and read", async () => {
  const { fake, extract } = harness();
  await assertSkipped(extract("bookstack:page:9999999999"));
  assert.equal(fake.requests[0]?.path, "/api/pages/9999999999");
});

test("a bad token aborts the run", async () => {
  const { fake, extract } = harness();
  fake.failNext({ status: 401 }, 1, isPath("/api/pages/100"));
  assert.equal(await codeOf(extract("bookstack:page:100")), "BAD_CREDENTIALS");
});

test("rate limiting aborts the run", async () => {
  const { fake, extract } = harness(sampleState(), { maxRetries: 0 });
  fake.rateLimitNext(1, 1);
  assert.equal(await codeOf(extract("bookstack:page:100")), "RATE_LIMITED");
});

test("a 5xx on the page, the book or the chapter aborts the run", async () => {
  for (const path of ["/api/pages/100", "/api/books/1", "/api/chapters/10"]) {
    const { fake, extract } = harness(sampleState(), { maxRetries: 0 });
    fake.failNext({ status: 500 }, 1, isPath(path));
    assert.equal(
      await codeOf(extract("bookstack:page:100")),
      "BAD_RESPONSE",
      path,
    );
  }
});

test("a malformed page, book or chapter aborts the run", async () => {
  for (const path of ["/api/pages/100", "/api/books/1", "/api/chapters/10"]) {
    const { fake, extract } = harness();
    fake.failNext(
      { status: 200, body: JSON.stringify({ id: 1 }) },
      1,
      isPath(path),
    );
    assert.equal(
      await codeOf(extract("bookstack:page:100")),
      "BAD_RESPONSE",
      path,
    );
  }
});

test("a non-JSON answer on the page, book or chapter read is BAD_RESPONSE, not a skip", async () => {
  for (const path of ["/api/pages/100", "/api/books/1", "/api/chapters/10"]) {
    const { fake, extract } = harness();
    fake.failNext({ status: 200, body: "<html></html>" }, 1, isPath(path));
    await assert.rejects(extract("bookstack:page:100"), (error) => {
      assert.ok(!(error instanceof ConnectorItemSkipError), path);
      assert.ok(error instanceof BookstackError, path);
      assert.equal(error.code, "BAD_RESPONSE", path);
      return true;
    });
  }
});

test("a page whose chapter belongs to another book aborts the run", async () => {
  const state = sampleState();
  state.chapters.push({ id: 11, book_id: 2, name: "Other", slug: "other" });
  state.pages.find((p) => p.id === 100)!.chapter_id = 11;
  assert.equal(
    await codeOf(harness(state).extract("bookstack:page:100")),
    "BAD_RESPONSE",
  );
});

test("a hostile slug is LINK_INVALID", async () => {
  const state = sampleState();
  state.pages.find((p) => p.id === 100)!.slug = "../x";
  assert.equal(
    await codeOf(harness(state).extract("bookstack:page:100")),
    "LINK_INVALID",
  );
});

test("an aborted signal stops before any request", async () => {
  const { fake, client } = harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    extractBookstackPage({
      client,
      externalId: "bookstack:page:100",
      siteBase: SITE,
      signal: controller.signal,
    }),
  );
  assert.equal(fake.requests.length, 0);
});

test("the token appears in no result and in no URL", async () => {
  const { fake, extract } = harness(withBody());
  const out = await extract("bookstack:page:100");
  const dump = JSON.stringify(out);
  assert.ok(!dump.includes(DEFAULT_TOKEN_SECRET));
  assert.ok(!dump.includes(DEFAULT_TOKEN_ID));
  for (const request of fake.requests as FakeBookstack["requests"]) {
    assert.ok(!request.url.includes(DEFAULT_TOKEN_SECRET));
    assert.ok(!request.url.includes(DEFAULT_TOKEN_ID));
  }
});
