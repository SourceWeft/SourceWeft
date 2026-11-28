import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTION_DEADLINE_MS,
  BOOKSTACK_ID_PATTERN,
  BOOKSTACK_SITE_URL_PATTERN,
  BOOKSTACK_USER_AGENT,
  MAX_BROWSE_ENTRIES,
  MAX_ITEMS,
  MAX_METADATA_TERMS,
  MAX_REQUESTS,
  MAX_RESPONSE_BYTES,
  MAX_RETRIES,
  MAX_RETRY_DELAY_MS,
  MAX_SCAN_RESTARTS,
  MAX_SELECTED_ITEMS,
  MAX_TEXT_CHARS,
  MIN_REQUEST_GAP_MS,
  PAGE_SIZE,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAY_MS,
  SCAN_TIMEOUT_MS,
  bookstackConnectorContribution,
} from "../src";

// A minimal JSON Schema subset check, covering exactly the keywords the
// contribution schemas use (type, enum, pattern, min/maxItems, maxLength,
// uniqueItems, items, properties, required, additionalProperties). The
// backend validator ignores minItems/maxLength, so the rules that matter at
// runtime are also expressed through enum, pattern, maxItems, uniqueItems and
// additionalProperties.
type JsonSchema = {
  readonly enum?: readonly unknown[];
  readonly anyOf?: readonly JsonSchema[];
  readonly type?: string | readonly string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  items?: JsonSchema;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  additionalProperties?: boolean;
};

function valid(schema: JsonSchema, value: unknown): boolean {
  if (schema.anyOf && !schema.anyOf.some((variant) => valid(variant, value)))
    return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type !== undefined) {
    const types: string[] = Array.isArray(schema.type)
      ? schema.type
      : [schema.type];
    const actual =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (!types.includes(actual)) return false;
  }
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false;
    if (schema.minLength !== undefined && value.length < schema.minLength)
      return false;
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      return false;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      return false;
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return false;
    if (
      schema.uniqueItems &&
      new Set(value.map((v) => JSON.stringify(v))).size !== value.length
    )
      return false;
    const itemSchema = schema.items;
    if (itemSchema && !value.every((v) => valid(itemSchema, v))) return false;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) return false;
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record))
        if (!(key in (schema.properties ?? {}))) return false;
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in record && !valid(child, record[key])) return false;
    }
  }
  return true;
}

const config = bookstackConnectorContribution.configSchema;
const item = (id: string, kind: string) => ({ id, kind });
const base = { siteUrl: "https://docs.example.com", items: [] as unknown[] };

test("the config schema accepts a bare site, a subfolder site and one item of each kind", () => {
  assert.ok(valid(config, base));
  assert.ok(valid(config, { siteUrl: "https://docs.example.com" }));
  assert.ok(valid(config, { ...base, siteUrl: "https://example.com/wiki" }));
  assert.ok(valid(config, { ...base, siteUrl: "https://example.com/a/b/" }));
  assert.ok(
    valid(config, {
      ...base,
      items: [
        item("book:1", "book"),
        item("chapter:12", "chapter"),
        item("page:4294967295", "page"),
      ],
    }),
  );
  assert.ok(
    valid(config, {
      ...base,
      items: Array.from({ length: 500 }, (_, i) =>
        item(`page:${i + 1}`, "page"),
      ),
    }),
  );
});

test("the config schema rejects malformed site URLs", () => {
  const bad = [
    "http://docs.example.com",
    "https://user@docs.example.com",
    "https://user:pw@docs.example.com",
    "https://docs.example.com?x=1",
    "https://docs.example.com/?x=1",
    "https://docs.example.com/c#frag",
    "https://docs.example.com:8443",
    "https://[::1]",
    "https://[::1]/wiki",
    "https://docs.example.com/a b",
    "docs.example.com",
    "",
  ];
  for (const siteUrl of bad) {
    assert.equal(valid(config, { ...base, siteUrl }), false, siteUrl);
  }
  assert.equal(valid(config, { items: [] }), false);
});

test("the config schema rejects malformed items, duplicates, too many items and extra keys", () => {
  const bad: Record<string, unknown>[] = [
    { ...base, items: [item("book:0", "book")] },
    { ...base, items: [item("book:012", "book")] },
    { ...base, items: [item("shelf:1", "shelf")] },
    { ...base, items: [item("page:abc", "page")] },
    { ...base, items: [item("page:12345678901", "page")] },
    { ...base, items: [item("Book:1", "book")] },
    { ...base, items: [item("book:1 ", "book")] },
    { ...base, items: [item("book:-1", "book")] },
    { ...base, items: [item("1", "book")] },
    { ...base, items: [item("", "book")] },
    { ...base, items: [item("book:1", "shelf")] },
    { ...base, items: [{ id: "book:1", kind: "book", extra: 1 }] },
    { ...base, items: [{ id: "book:1" }] },
    { ...base, items: [item("book:1", "book"), item("book:1", "book")] },
    {
      ...base,
      items: Array.from({ length: 501 }, (_, i) =>
        item(`page:${i + 1}`, "page"),
      ),
    },
    { ...base, extra: true },
  ];
  for (const value of bad) {
    assert.equal(valid(config, value), false, JSON.stringify(value));
  }
});

test("the config schema has the exact shape and holds no credential field", () => {
  assert.deepEqual(Object.keys(config.properties).sort(), ["items", "siteUrl"]);
  assert.deepEqual([...config.required], ["siteUrl"]);
  assert.equal(config.additionalProperties, false);
  assert.deepEqual(config.properties.items.default, []);
  assert.equal(config.properties.items.maxItems, 500);
  assert.equal(config.properties.items.uniqueItems, true);
  assert.deepEqual(config.properties.items.items.properties.kind.enum, [
    "book",
    "chapter",
    "page",
  ]);
  const names = Object.keys(config.properties).join(" ").toLowerCase();
  for (const word of ["key", "token", "secret", "password", "credential"]) {
    assert.equal(names.includes(word), false, word);
  }
  assert.equal(
    BOOKSTACK_SITE_URL_PATTERN,
    "^https://[A-Za-z0-9.-]{1,253}(/[A-Za-z0-9._~/-]{0,300})?$",
  );
  assert.equal(config.properties.siteUrl.pattern, BOOKSTACK_SITE_URL_PATTERN);
  assert.equal(BOOKSTACK_ID_PATTERN, "^(book|chapter|page):[1-9][0-9]{0,9}$");
});

test("the action inputs are validated", () => {
  const [browse, search, describe] = bookstackConnectorContribution.actions;
  assert.ok(valid(browse.inputSchema, {}));
  assert.ok(valid(browse.inputSchema, { containerId: null }));
  assert.ok(valid(browse.inputSchema, { containerId: "book:3" }));
  assert.ok(valid(browse.inputSchema, { containerId: "chapter:9" }));
  assert.ok(valid(browse.inputSchema, { cursor: "x" }));
  assert.equal(valid(browse.inputSchema, { containerId: "page:3" }), false);
  assert.equal(valid(browse.inputSchema, { containerId: "book:0" }), false);
  assert.equal(valid(browse.inputSchema, { cursor: "x".repeat(4097) }), false);
  assert.equal(valid(browse.inputSchema, { other: 1 }), false);

  assert.ok(valid(search.inputSchema, { query: "hello" }));
  assert.ok(valid(search.inputSchema, { query: "hello", cursor: "c" }));
  assert.ok(valid(search.inputSchema, { query: "x".repeat(200) }));
  assert.equal(valid(search.inputSchema, {}), false);
  assert.equal(valid(search.inputSchema, { query: "" }), false);
  assert.equal(valid(search.inputSchema, { query: "x".repeat(201) }), false);
  assert.equal(
    valid(search.inputSchema, { query: "a", cursor: "x".repeat(4097) }),
    false,
  );
  assert.equal(valid(search.inputSchema, { query: "a", other: 1 }), false);

  assert.ok(
    valid(describe.inputSchema, { ids: ["book:1", "chapter:2", "page:3"] }),
  );
  assert.equal(valid(describe.inputSchema, { ids: [] }), false);
  assert.equal(valid(describe.inputSchema, {}), false);
  assert.equal(valid(describe.inputSchema, { ids: ["12"] }), false);
  assert.equal(valid(describe.inputSchema, { ids: ["shelf:1"] }), false);
  assert.equal(valid(describe.inputSchema, { ids: ["page:0"] }), false);
  assert.equal(
    valid(describe.inputSchema, { ids: ["page:1"], items: [] }),
    false,
  );
  assert.ok(
    valid(describe.inputSchema, {
      ids: Array.from({ length: 100 }, (_, i) => `page:${i + 1}`),
    }),
  );
  assert.equal(
    valid(describe.inputSchema, {
      ids: Array.from({ length: 101 }, (_, i) => `page:${i + 1}`),
    }),
    false,
  );
});

// The schema only fixes the outer shape; the site URL parser (a later task)
// does the semantic checks. This test pins the gap so it stays deliberate.
test("schema accepts shapes that the site URL parser must reject later", () => {
  for (const siteUrl of [
    "https://127.0.0.1",
    "https://2130706433",
    "https://localhost",
    "https://example..com",
    "https://-example.com",
    "https://example.com/a//b",
    "https://example.com/a/../b",
  ]) {
    assert.ok(valid(config, { ...base, siteUrl }), siteUrl);
  }
});

test("limits hold the documented values", () => {
  assert.equal(PAGE_SIZE, 500);
  assert.equal(MAX_ITEMS, 5_000);
  assert.equal(MAX_REQUESTS, 2_000);
  assert.equal(SCAN_TIMEOUT_MS, 900_000);
  assert.equal(REQUEST_TIMEOUT_MS, 30_000);
  assert.equal(MAX_RESPONSE_BYTES, 10_485_760);
  assert.equal(MAX_RETRIES, 2);
  assert.equal(RETRY_DELAY_MS, 10_000);
  assert.equal(MAX_RETRY_DELAY_MS, 30_000);
  assert.equal(MIN_REQUEST_GAP_MS, 400);
  assert.equal(MAX_SELECTED_ITEMS, 500);
  assert.equal(MAX_TEXT_CHARS, 500_000);
  assert.equal(MAX_METADATA_TERMS, 50);
  assert.equal(ACTION_DEADLINE_MS, 60_000);
  assert.equal(MAX_SCAN_RESTARTS, 2);
  assert.equal(MAX_BROWSE_ENTRIES, 500);
  assert.equal(
    BOOKSTACK_USER_AGENT,
    "SourceWeft-BookStackConnector/1.0 (+https://sourceweft.com)",
  );
});
