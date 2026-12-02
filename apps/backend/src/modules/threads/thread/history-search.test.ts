import assert from "node:assert/strict";
import { test } from "vitest";

// history-search.ts imports @sourceweft/db, whose module throws without a
// DATABASE_URL. These tests exercise only the pure helpers (no query runs), so
// a placeholder URL — the Pool never connects — is enough to load the module.
process.env.DATABASE_URL ??= "postgresql://placeholder:5432/placeholder";

const {
  splitSearchTerms,
  encodeReadCursor,
  decodeReadCursor,
  truncateEscaped,
  CHAT_READ_PAGE_MAX_CHARS,
  CHAT_READ_PAGE_MAX_MESSAGES,
} = await import("./history-search");

test("a maximal chat_read result stays well under the offload / redaction caps", () => {
  // Deep Agents evicts a tool result to `/large_tool_results/` (LangGraph state)
  // only when its serialized content exceeds `toolTokenLimitBeforeEvict` (its
  // default, 20_000 tokens) × 4 chars = 80_000 chars. A `chat_read` page is
  // capped at CHAT_READ_PAGE_MAX_CHARS of escaped content across at most
  // CHAT_READ_PAGE_MAX_MESSAGES messages; with a bounded title (≤80 chars, ≤5×
  // escaped), header and per-message JSON overhead, the worst-case result is far
  // below 80_000 — so a chat_read result can never be offloaded there (a memory
  // result, smaller still, never could). This also keeps it under the 32_768
  // pre-parse cap the observability and history scrubs use, so a real result is
  // never missed by redaction. Guards against a future cap change reopening it.
  const worstCaseResultChars =
    CHAT_READ_PAGE_MAX_CHARS + // escaped message content, total
    CHAT_READ_PAGE_MAX_MESSAGES * 120 + // per-message JSON keys/overhead
    80 * 5 + // escaped title
    512; // header + structural overhead
  assert.ok(worstCaseResultChars < 32_768, `${worstCaseResultChars}`);
  assert.ok(worstCaseResultChars < 80_000, `${worstCaseResultChars}`);
});

test("splitSearchTerms splits on whitespace and punctuation, keeping CJK runs whole", () => {
  assert.deepEqual(splitSearchTerms("quarterly report"), [
    "quarterly",
    "report",
  ]);
  // Commas, slashes and other punctuation separate terms too.
  assert.deepEqual(splitSearchTerms("alpha, beta/gamma; delta"), [
    "alpha",
    "beta",
    "gamma",
    "delta",
  ]);
  // A CJK run without spaces is a single term (CJK are letters).
  assert.deepEqual(splitSearchTerms("季度报告"), ["季度报告"]);
  // Spaces between CJK keywords split them into separate terms.
  assert.deepEqual(splitSearchTerms("季度 报告"), ["季度", "报告"]);
});

test("splitSearchTerms de-duplicates case-insensitively and caps at eight terms", () => {
  assert.deepEqual(splitSearchTerms("Cat cat CAT dog"), ["Cat", "dog"]);
  const terms = splitSearchTerms("a b c d e f g h i j k l");
  assert.equal(terms.length, 8);
  assert.deepEqual(terms, ["a", "b", "c", "d", "e", "f", "g", "h"]);
});

test("splitSearchTerms returns nothing for an empty or punctuation-only query", () => {
  assert.deepEqual(splitSearchTerms(""), []);
  assert.deepEqual(splitSearchTerms("   "), []);
  assert.deepEqual(splitSearchTerms(",.;:!? -- //"), []);
});

test("splitSearchTerms drops NUL bytes (PostgreSQL text cannot carry them)", () => {
  // A NUL embedded in a term would make the driver reject the whole query; it
  // is stripped so the term still searches as the rest of its text.
  assert.deepEqual(splitSearchTerms("bud\u0000get plan"), ["budget", "plan"]);
  assert.deepEqual(splitSearchTerms("\u0000\u0000"), []);
});

test("a read cursor round-trips through encode/decode", () => {
  const cursor = { createdAt: "2026-06-01T00:00:03.000Z", id: "msg_42" };
  const token = encodeReadCursor(cursor);
  // Opaque and url-safe: no characters that need escaping in JSON or a URL.
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeReadCursor(token), cursor);
});

test("decodeReadCursor returns null for anything malformed, never throwing", () => {
  assert.equal(decodeReadCursor("not-base64-$$$"), null);
  assert.equal(
    decodeReadCursor(Buffer.from("not json").toString("base64url")),
    null,
  );
  assert.equal(
    decodeReadCursor(
      Buffer.from(JSON.stringify({ c: 1 })).toString("base64url"),
    ),
    null,
  );
  assert.equal(
    decodeReadCursor(
      Buffer.from(JSON.stringify({ i: "x" })).toString("base64url"),
    ),
    null,
  );
  // Valid JSON that is not a cursor shape: an array, a bare value, a junk object.
  assert.equal(
    decodeReadCursor(
      Buffer.from(JSON.stringify([1, 2, 3])).toString("base64url"),
    ),
    null,
  );
  assert.equal(
    decodeReadCursor(Buffer.from(JSON.stringify(42)).toString("base64url")),
    null,
  );
  assert.equal(
    decodeReadCursor(
      Buffer.from(JSON.stringify({ foo: "bar" })).toString("base64url"),
    ),
    null,
  );
  // Right-shaped fields but a `c` that is not a parseable timestamp is rejected.
  assert.equal(
    decodeReadCursor(
      Buffer.from(JSON.stringify({ c: "zzz", i: "x" })).toString("base64url"),
    ),
    null,
  );
  // An empty id is rejected too.
  assert.equal(
    decodeReadCursor(
      Buffer.from(
        JSON.stringify({ c: "2026-06-01T00:00:03.000Z", i: "" }),
      ).toString("base64url"),
    ),
    null,
  );
});

test("truncateEscaped caps length without splitting a surrogate pair or an entity", () => {
  // An emoji (a surrogate pair) straddles the cap: the lone high surrogate left
  // by a raw slice must be dropped, not returned (jsonb would reject it).
  const body = "a".repeat(9);
  const withEmoji = `${body}\u{1F600}bcd`; // 😀 occupies code units 9 and 10
  const cut = truncateEscaped(withEmoji, 10);
  assert.equal(cut, body); // the split emoji is removed, nothing dangling
  assert.ok(cut.length <= 10);
  // No lone surrogate at the boundary.
  const lastUnit = cut.charCodeAt(cut.length - 1);
  assert.ok(lastUnit < 0xd800 || lastUnit > 0xdbff);
  // A dangling partial HTML entity is also trimmed.
  assert.equal(truncateEscaped("xy&amp", 5), "xy");
  // Nothing to do when already within the cap.
  assert.equal(truncateEscaped("short", 10), "short");
});
