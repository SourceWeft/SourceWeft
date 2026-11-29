import assert from "node:assert/strict";
import test from "node:test";
import { HTML_TO_MARKDOWN_MAX_INPUT_CHARS } from "@sourceweft/html-text";
import { DevError } from "../src/errors";
import { MAX_TEXT_CHARS } from "../src/limits";
import { parseArticle, type DevArticle } from "../src/model";
import { renderContent } from "../src/render";

function article(raw: Record<string, unknown> = {}): DevArticle {
  return parseArticle({
    type_of: "article",
    id: 101,
    title: "First post",
    slug: "first-post-1a2b",
    url: "https://dev.to/ben/first-post-1a2b",
    canonical_url: "https://dev.to/ben/first-post-1a2b",
    published_at: "2026-01-01T10:00:00Z",
    edited_at: null,
    tag_list: "javascript, webdev",
    tags: ["javascript", "webdev"],
    reading_time_minutes: 3,
    user: { name: "Ben Hall", username: "ben" },
    body_html: "<p>First paragraph.</p><p>Second.</p>",
    body_markdown: "# MARKDOWN FIELD MUST NOT APPEAR {% embed x %}",
    ...raw,
  });
}

test("renders the heading, the metadata list and the body", () => {
  assert.equal(
    renderContent(article()),
    [
      "# First post",
      "",
      "- Author: Ben Hall (@ben)",
      "- Tags: javascript, webdev",
      "- Published: 2026-01-01T10:00:00.000Z",
      "- URL: https://dev.to/ben/first-post-1a2b",
      "",
      "First paragraph.",
      "",
      "Second.",
    ].join("\n"),
  );
});

test("Organization, Edited and Canonical URL appear only when present", () => {
  const plain = renderContent(article());
  assert.ok(!plain.includes("Organization:"));
  assert.ok(!plain.includes("Edited:"));
  assert.ok(!plain.includes("Canonical URL:"));
  const full = renderContent(
    article({
      edited_at: "2026-01-03T10:00:00Z",
      organization: { name: "Acme Inc", username: "acme" },
      canonical_url: "https://example.org/original",
    }),
  );
  assert.ok(full.includes("- Organization: Acme Inc\n"));
  assert.ok(full.includes("- Edited: 2026-01-03T10:00:00.000Z\n"));
  assert.ok(full.includes("- Canonical URL: https://example.org/original\n"));
});

test("a canonical url that is not https is not rendered", () => {
  for (const canonical of [
    "javascript:alert(1)",
    "http://example.org/x",
    "https://u:p@example.org/",
    "garbage",
  ]) {
    const text = renderContent(article({ canonical_url: canonical }));
    assert.ok(!text.includes("Canonical URL"), canonical);
    assert.ok(!text.includes("javascript:"), canonical);
  }
});

test("a hostile title, name, organization or tag stays on one line", () => {
  const text = renderContent(
    article({
      title: "T\n## Injected\n---\n[x](https://evil.example)",
      user: { name: "N\n\n# Heading\n- Fake: row", username: "ben" },
      organization: { name: "O\n---\n<b>x</b>", username: "acme" },
      tag_list: ["a\n## h", "[l](https://evil.example)", "x\n---"],
      tags: undefined,
    }),
  );
  const head = text.split("\n\nFirst paragraph.")[0] as string;
  const lines = head.split("\n");
  assert.ok((lines[0] as string).startsWith("# T "));
  assert.equal(lines[1], "");
  for (const line of lines.slice(2)) assert.match(line, /^- (?:\w+ ?\w*): /);
  assert.equal(lines.filter((l) => l.startsWith("#")).length, 1);
  assert.equal(lines.filter((l) => /^-{3,}$/.test(l)).length, 0);
  // Every bracket is escaped, so no link can form.
  assert.ok(!/(^|[^\\])[[\]]/.test(head));
  assert.ok(head.includes("\\[l\\](https://evil.example)"));
  assert.ok(!head.includes("<b>"));
  // Exactly the expected rows, none forged.
  assert.deepEqual(
    lines.slice(2).map((l) => l.split(":")[0]),
    ["- Author", "- Organization", "- Tags", "- Published", "- URL"],
  );
});

test("body_markdown is ignored and the body comes from body_html", () => {
  const text = renderContent(article());
  assert.ok(!text.includes("MARKDOWN FIELD"));
  assert.ok(!text.includes("{% embed"));
  assert.ok(text.includes("First paragraph."));
});

test("a hostile body is converted, not passed through", () => {
  const text = renderContent(
    article({
      body_html:
        '<script>alert(1)</script><p onclick="x()">Safe <a href="javascript:alert(1)">link</a></p><iframe src="https://evil.example"></iframe>',
    }),
  );
  assert.ok(!text.includes("<script"));
  assert.ok(!text.includes("alert(1)"));
  assert.ok(!text.includes("javascript:"));
  assert.ok(!text.includes("<iframe"));
  assert.ok(text.includes("Safe"));
});

test("an article with an empty body is just the header", () => {
  const text = renderContent(article({ body_html: "" }));
  assert.ok(text.endsWith("- URL: https://dev.to/ben/first-post-1a2b"));
});

test("a long body is cut at MAX_TEXT_CHARS with the final truncation line", () => {
  const body = Array.from(
    { length: 20_000 },
    (_, i) => `<p>Paragraph ${i} ${"x".repeat(40)}</p>`,
  ).join("");
  const text = renderContent(article({ body_html: body }));
  assert.ok(text.length <= MAX_TEXT_CHARS);
  assert.ok(text.length > MAX_TEXT_CHARS - 200);
  assert.ok(text.endsWith("\n\n[Content truncated]"));
  assert.ok(text.startsWith("# First post\n"));
});

test("a smaller cap is honoured and a body that fits is not marked", () => {
  const body = "<p>" + "word ".repeat(1_000) + "</p>";
  const cut = renderContent(article({ body_html: body }), 500);
  assert.ok(cut.length <= 500);
  assert.ok(cut.endsWith("[Content truncated]"));
  assert.ok(!renderContent(article()).includes("[Content truncated]"));
  assert.throws(() => renderContent(article(), 10), RangeError);
});

test("html past the converter's input ceiling is marked truncated", () => {
  const html = "<p>short</p>" + " ".repeat(HTML_TO_MARKDOWN_MAX_INPUT_CHARS);
  assert.ok(
    renderContent(article({ body_html: html })).endsWith("[Content truncated]"),
  );
});

test("a hostile article url fails with LINK_INVALID", () => {
  assert.throws(
    () => renderContent(article({ url: "https://evil.example/x" })),
    (error: unknown) =>
      error instanceof DevError && error.code === "LINK_INVALID",
  );
});

test("a url with link syntax in its path cannot render a forged link", () => {
  const hostile = "https://dev.to/a[b](https://evil.example)";
  const text = renderContent(article({ url: hostile }));
  const row = text.split("\n").find((line) => line.startsWith("- URL: "));
  assert.equal(row, "- URL: https://dev.to/a\\[b\\](https://evil.example)");
  // Every bracket in the header is escaped, so no link can form.
  const head = text.split("\n\nFirst paragraph.")[0] as string;
  assert.ok(!/(^|[^\\])[[\]]/.test(head));
});

test("a plain dev.to url renders unchanged", () => {
  const text = renderContent(
    article({ url: "https://dev.to/ben/post-1a2b?x=1&y=2#top" }),
  );
  assert.ok(
    text.includes("\n- URL: https://dev.to/ben/post-1a2b?x=1&y=2#top\n"),
  );
});
