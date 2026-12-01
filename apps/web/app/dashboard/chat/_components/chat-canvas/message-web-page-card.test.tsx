// @vitest-environment jsdom
import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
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

test("shows host, size and truncation, and the text only as plain text", async () => {
  const { container } = await mountWithIntl(<MessageWebPageCard page={page} />);
  const text = container.textContent ?? "";
  assert.match(text, /example\.com/);
  assert.match(text, /Truncated/);
  assert.match(text, /characters/);
  assert.ok(text.includes(page.text));
  assert.equal(container.querySelector("img"), null);
  const link = container.querySelector("a");
  assert.equal(link?.getAttribute("href"), page.url);
  assert.match(link?.getAttribute("rel") ?? "", /noreferrer/);
});
