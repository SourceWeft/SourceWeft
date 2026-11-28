import assert from "node:assert/strict";
import test from "node:test";
import { HTML_TO_MARKDOWN_MAX_INPUT_CHARS } from "@sourceweft/html-text";
import { BookstackError } from "../src/errors";
import { MAX_TEXT_CHARS } from "../src/limits";
import {
  parsePage,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPage,
} from "../src/model";
import { renderContent } from "../src/render";

const SITE = "https://docs.example";

const book: BookstackBook = { id: 1, name: "Handbook", slug: "handbook" };
const chapter: BookstackChapter = {
  id: 10,
  bookId: 1,
  name: "Basics",
  slug: "basics",
};

function page(overrides: Partial<BookstackPage> = {}): BookstackPage {
  return {
    ...parsePage({
      id: 100,
      book_id: 1,
      chapter_id: 10,
      name: "Intro",
      slug: "intro",
      html: "<p>First paragraph.</p><p>Second.</p>",
      markdown: "# MARKDOWN FIELD MUST NOT APPEAR",
      draft: false,
      template: false,
      created_at: "2026-01-01T00:00:00.000000Z",
      updated_at: "2026-01-02T03:04:05.000000Z",
      tags: [{ name: "audience", value: "everyone", order: 0 }],
    }),
    ...overrides,
  };
}

test("renders the heading, the metadata list and the body", () => {
  assert.equal(
    renderContent({ page: page(), book, chapter }, SITE),
    [
      "# Intro",
      "",
      "- Book: Handbook",
      "- Chapter: Basics",
      "- Tags: audience: everyone",
      "- Created: 2026-01-01T00:00:00.000Z",
      "- Updated: 2026-01-02T03:04:05.000Z",
      "- URL: https://docs.example/books/handbook/page/intro",
      "",
      "First paragraph.",
      "",
      "Second.",
    ].join("\n"),
  );
});

test("the Chapter line is shown only when the page has a chapter", () => {
  const markdown = renderContent(
    { page: page({ chapterId: null }), book, chapter: null },
    SITE,
  );
  assert.ok(!markdown.includes("Chapter"));
  assert.ok(markdown.includes("- Book: Handbook"));
});

test("tags without a value show the name only; no tags leaves the line out", () => {
  const some = renderContent(
    {
      page: page({
        tags: [
          { name: "draft-review", value: "" },
          { name: "team", value: "docs" },
        ],
      }),
      book,
      chapter,
    },
    SITE,
  );
  assert.ok(some.includes("- Tags: draft-review, team: docs\n"));
  const none = renderContent({ page: page({ tags: [] }), book, chapter }, SITE);
  assert.ok(!none.includes("Tags"));
});

test("a page without a body leaves only the heading and metadata", () => {
  const markdown = renderContent(
    { page: page({ html: "" }), book, chapter },
    SITE,
  );
  assert.ok(
    markdown.endsWith("- URL: https://docs.example/books/handbook/page/intro"),
  );
});

test("an empty name renders as Untitled", () => {
  assert.ok(
    renderContent({ page: page({ name: "" }), book, chapter }, SITE).startsWith(
      "# Untitled\n",
    ),
  );
});

test("hostile names stay on one line and cannot form blocks, links or sections", () => {
  const nasty = "x\n\n## Page\n---\n[click](https://evil.example) <b> `code`";
  const markdown = renderContent(
    {
      page: page({
        name: nasty,
        tags: [{ name: nasty, value: nasty }],
      }),
      book: { ...book, name: nasty },
      chapter: { ...chapter, name: nasty },
    },
    SITE,
  );
  const lines = markdown.split("\n");
  const body = lines.indexOf("First paragraph.");
  const header = lines.slice(0, body - 1);
  // The heading, a blank, then exactly Book, Chapter, Tags, Created, Updated, URL.
  assert.equal(header[0]!.startsWith("# "), true);
  assert.equal(header[1], "");
  assert.equal(header.length, 2 + 6);
  for (const row of header.slice(2)) assert.match(row, /^- [A-Za-z]+: /);
  assert.ok(!lines.some((line) => /^#{2,}\s/.test(line)));
  assert.ok(!lines.includes("---"));
  for (const line of header) {
    assert.ok(!/(^|[^\\])\[[^\]]*\]\(/.test(line), line);
    assert.ok(!/(^|[^\\])</.test(line), line);
  }
});

/** No lone surrogate: every high one is followed by a low one. */
function wellFormed(text: string): boolean {
  return !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
    text,
  );
}

test("a surrogate pair at a cut boundary is never split", () => {
  // Each emoji is two UTF-16 units, so every cap lands inside one for some
  // offset: the output must always be well-formed.
  const html = `<p>${"\u{1F600}".repeat(400)}</p>`;
  for (let cap = 150; cap < 170; cap += 1) {
    const markdown = renderContent(
      { page: page({ html }), book, chapter },
      SITE,
      cap,
    );
    assert.ok(markdown.length <= cap, `cap ${cap}`);
    assert.ok(wellFormed(markdown), `cap ${cap}`);
    assert.equal(markdown.split("\n").at(-1), "[Content truncated]");
  }
  const longName = `# ${"\u{1F600}".repeat(1_500)}`;
  for (const name of [longName, `a${longName}`]) {
    const markdown = renderContent(
      { page: page({ name }), book, chapter },
      SITE,
    );
    assert.ok(wellFormed(markdown));
  }
});

test("bidi and control characters in a name are stripped or collapsed", () => {
  const name = "A\u202EB\u2066C\u200ED\u0000E\u0007F\tG\u2029H";
  const markdown = renderContent(
    {
      page: page({ name }),
      book: { ...book, name },
      chapter: { ...chapter, name },
    },
    SITE,
  );
  const header = markdown.split("\n").slice(0, 5);
  assert.equal(header[0], "# ABCD E F G H");
  assert.equal(header[2], "- Book: ABCD E F G H");
  assert.equal(header[3], "- Chapter: ABCD E F G H");
  assert.ok(
    !/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u0000\u0007]/u.test(
      markdown,
    ),
  );
});

test("a hostile body is converted by htmlToMarkdown, not copied", () => {
  const markdown = renderContent(
    {
      page: page({
        html: '<script>alert(1)</script><h2>Section</h2><p onclick="x()">Text <a href="https://a.example/">link</a></p><style>p{}</style>',
      }),
      book,
      chapter,
    },
    SITE,
  );
  assert.ok(!markdown.includes("alert(1)"));
  assert.ok(!markdown.includes("onclick"));
  assert.ok(!markdown.includes("p{}"));
  assert.ok(markdown.includes("## Section"));
  assert.ok(markdown.includes("[link](https://a.example/)"));
});

test("the API markdown field is never used", () => {
  const markdown = renderContent({ page: page(), book, chapter }, SITE);
  assert.ok(!markdown.includes("MARKDOWN FIELD"));
});

test("a huge body is cut at MAX_TEXT_CHARS with a final truncation line", () => {
  const html = Array.from(
    { length: 20_000 },
    (_, i) => `<p>${i} ${"word ".repeat(10)}</p>`,
  ).join("");
  const markdown = renderContent({ page: page({ html }), book, chapter }, SITE);
  assert.ok(markdown.length <= MAX_TEXT_CHARS);
  assert.ok(markdown.length > MAX_TEXT_CHARS - 1_000);
  assert.equal(markdown.split("\n").at(-1), "[Content truncated]");
  assert.ok(markdown.startsWith("# Intro\n"));
});

test("a small cap is respected and the marker still ends the text", () => {
  const input = {
    page: page({ html: `<p>${"a".repeat(1_000)}</p>` }),
    book,
    chapter,
  };
  const markdown = renderContent(input, SITE, 300);
  assert.ok(markdown.length <= 300);
  assert.equal(markdown.split("\n").at(-1), "[Content truncated]");
  assert.throws(() => renderContent(input, SITE, 10), RangeError);
});

test("input past the converter's ceiling is a truncation even when the text is short", () => {
  const html = `<p>short</p>${" ".repeat(HTML_TO_MARKDOWN_MAX_INPUT_CHARS)}<p>unseen</p>`;
  const markdown = renderContent({ page: page({ html }), book, chapter }, SITE);
  assert.equal(markdown.split("\n").at(-1), "[Content truncated]");
  assert.ok(!markdown.includes("unseen"));
});

test("a hostile slug is LINK_INVALID and a page of another book is BAD_RESPONSE", () => {
  assert.throws(
    () => renderContent({ page: page({ slug: "../x" }), book, chapter }, SITE),
    (error: unknown) =>
      error instanceof BookstackError && error.code === "LINK_INVALID",
  );
  assert.throws(
    () => renderContent({ page: page({ bookId: 2 }), book, chapter }, SITE),
    (error: unknown) =>
      error instanceof BookstackError && error.code === "BAD_RESPONSE",
  );
});
