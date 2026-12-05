// @vitest-environment jsdom
import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import { click, mountWithIntl, unmountAll } from "@/test/react";
import { MessageWebPageCard } from "./message-web-page-card";

afterEach(unmountAll);

const page = {
  type: "web_page" as const,
  id: "p1",
  url: "https://example.com/a",
  title: "",
  text: "![x](https://evil.example/x.png) <img src=y> BODY",
  kind: "page" as const,
  truncated: true,
};

const toggle = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;

test("a page takes one row until it is opened", async () => {
  const { container } = await mountWithIntl(<MessageWebPageCard page={page} />);
  assert.equal(toggle(container).getAttribute("aria-expanded"), "false");
  // Untitled pages are named by their host.
  assert.match(toggle(container).textContent ?? "", /^example\.com/);
  assert.match(toggle(container).textContent ?? "", /characters/);
  assert.ok(!(container.textContent ?? "").includes("BODY"));
  assert.equal(container.querySelector("a"), null);
});

test("opened, it shows host, truncation and the text only as plain text", async () => {
  const { container } = await mountWithIntl(<MessageWebPageCard page={page} />);
  await click(toggle(container));
  assert.equal(toggle(container).getAttribute("aria-expanded"), "true");
  const text = container.textContent ?? "";
  assert.match(text, /Truncated/);
  assert.ok(text.includes(page.text));
  assert.equal(container.querySelector("img"), null);
  const link = container.querySelector("a");
  assert.equal(link?.textContent, "example.com");
  assert.equal(link?.getAttribute("href"), page.url);
  assert.match(link?.getAttribute("rel") ?? "", /noreferrer/);

  await click(toggle(container));
  assert.ok(!(container.textContent ?? "").includes("BODY"));
});
