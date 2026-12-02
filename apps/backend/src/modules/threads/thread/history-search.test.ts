import assert from "node:assert/strict";
import { test } from "vitest";

// history-search.ts imports @sourceweft/db, whose module throws without a
// DATABASE_URL. These tests exercise only the pure helpers (no query runs), so
// a placeholder URL — the Pool never connects — is enough to load the module.
process.env.DATABASE_URL ??= "postgresql://placeholder:5432/placeholder";

const { splitSearchTerms, encodeReadCursor, decodeReadCursor } =
  await import("./history-search");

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
});
