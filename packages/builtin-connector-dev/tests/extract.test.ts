import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorItemSkipError } from "@sourceweft/contracts";
import { createDevClient } from "../src/client";
import { DevError, type DevErrorCode } from "../src/errors";
import { extractDevArticle } from "../src/extract";
import { scanDev } from "../src/scan";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  sampleState,
  type FakeDev,
} from "./helpers/fake-dev";

function setup(): {
  fake: FakeDev;
  extract: (externalId: string) => ReturnType<typeof extractDevArticle>;
} {
  const fake = createFakeDev(sampleState());
  const client = () =>
    createDevClient({
      fetch: fake.fetch,
      sleep: async () => undefined,
      limits: { minRequestGapMs: 0 },
    });
  return {
    fake,
    extract: (externalId) =>
      extractDevArticle({ client: client(), externalId }),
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

test("the extracted hash equals the scan hash, for list and single-read tag shapes", async () => {
  const { fake, extract } = setup();
  const client = createDevClient({
    fetch: fake.fetch,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  const scanned = await scanDev({
    client,
    flavor: "public",
    items: [
      { id: "user:ben", kind: "user" },
      { id: "user:ada", kind: "user" },
    ],
  });
  assert.ok(scanned.items.length >= 3);
  for (const item of scanned.items) {
    const out = await extract(item.externalId);
    assert.equal(out.item.contentHash, item.contentHash, item.externalId);
    assert.deepEqual(out.item, item);
  }
});

test("the Markdown has the heading, the metadata and the body", async () => {
  const { fake, extract } = setup();
  fake.state.articles.find((a) => a.id === 102)!.body_html =
    "<p>Hello <strong>world</strong></p>";
  const out = await extract("dev:article:102");
  assert.ok("contentText" in out);
  assert.equal(out.contentText, out.markdown);
  assert.match(out.contentText, /^# Second post\n/);
  assert.match(out.contentText, /- Author: Ben Hall \(@ben\)/);
  assert.match(out.contentText, /- Organization: Acme Inc/);
  assert.match(out.contentText, /- Tags: devops/);
  assert.match(out.contentText, /- URL: https:\/\/dev\.to\/ben\//);
  assert.match(out.contentText, /Hello \*\*world\*\*/);
  assert.equal(out.item.externalId, "dev:article:102");
  assert.equal(out.item.mimeType, "text/markdown");
});

test("a 404 is skipped as unreadable", async () => {
  const { extract } = setup();
  await assert.rejects(
    () => extract("dev:article:999999"),
    (error: unknown) =>
      error instanceof ConnectorItemSkipError && error.reason === "unreadable",
  );
});

test("an unpublished article is skipped as unreadable", async () => {
  const { extract } = setup();
  await assert.rejects(
    () => extract("dev:article:103"),
    (error: unknown) => error instanceof ConnectorItemSkipError,
  );
});

test("an article edited between scan and extract returns the new hash", async () => {
  const { fake, extract } = setup();
  const before = await extract("dev:article:101");
  fake.state.articles.find((a) => a.id === 101)!.edited_at =
    "2026-03-01T00:00:00Z";
  const after = await extract("dev:article:101");
  assert.notEqual(after.item.contentHash, before.item.contentHash);
});

test("a malformed externalId is CONFIG_INVALID and nothing is requested", async () => {
  const { fake, extract } = setup();
  for (const id of [
    "",
    "dev:article:0",
    "dev:article:01",
    "dev:article:12345678901",
    "dev:article:-1",
    "dev:article:1a",
    "dev:article:1\n",
    "dev:user:1",
    "wordpress:post:1",
    "article:1",
    "dev:article:1/../2",
  ]) {
    assert.equal(
      await codeOf(extract(id)),
      "CONFIG_INVALID",
      JSON.stringify(id),
    );
  }
  assert.equal(fake.requests.length, 0);
});

test("a non-string externalId is CONFIG_INVALID", async () => {
  const { extract } = setup();
  assert.equal(
    await codeOf(extract(undefined as unknown as string)),
    "CONFIG_INVALID",
  );
});

test("a hostile article url is LINK_INVALID", async () => {
  const { fake, extract } = setup();
  fake.state.articles.find((a) => a.id === 101)!.url =
    "https://evil.example/ben/x";
  assert.equal(await codeOf(extract("dev:article:101")), "LINK_INVALID");
});

test("other failures abort: 500 is BAD_RESPONSE, a redirect is BLOCKED_ENDPOINT", async () => {
  const { fake, extract } = setup();
  fake.failNext({ status: 500 }, 3);
  assert.equal(await codeOf(extract("dev:article:101")), "BAD_RESPONSE");
  fake.redirectNext("https://evil.example/");
  assert.equal(await codeOf(extract("dev:article:101")), "BLOCKED_ENDPOINT");
});

test("the Markdown honours maxChars", async () => {
  const { fake } = setup();
  fake.state.articles.find((a) => a.id === 101)!.body_html =
    `<p>${"word ".repeat(2_000)}</p>`;
  const client = createDevClient({
    fetch: fake.fetch,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  const out = await extractDevArticle({
    client,
    externalId: "dev:article:101",
    maxChars: 300,
  });
  assert.ok("contentText" in out);
  assert.ok(out.contentText.length <= 300);
  assert.match(out.contentText, /\[Content truncated\]$/);
});

test("an aborted signal stops before any request", async () => {
  const { fake } = setup();
  const controller = new AbortController();
  controller.abort();
  const client = createDevClient({ fetch: fake.fetch });
  await assert.rejects(() =>
    extractDevArticle({
      client,
      externalId: "dev:article:101",
      signal: controller.signal,
    }),
  );
  assert.equal(fake.requests.length, 0);
});

test("neither a key nor an email appears in the extracted content", async () => {
  const fake = createFakeDev(sampleState());
  const client = createDevClient({
    fetch: fake.fetch,
    apiKey: DEFAULT_API_KEY,
    sleep: async () => undefined,
    limits: { minRequestGapMs: 0 },
  });
  const out = await extractDevArticle({
    client,
    externalId: "dev:article:101",
  });
  const text = JSON.stringify(out);
  assert.ok(!text.includes(DEFAULT_API_KEY));
  assert.ok(!text.includes("private.invalid"));
});
