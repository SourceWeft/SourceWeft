import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTION_DEADLINE_MS,
  DEV_ID_PATTERN,
  MAX_BROWSE_ENTRIES,
  MAX_READINESS_LOOKUPS,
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
  PER_PAGE,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAY_MS,
  SCAN_TIMEOUT_MS,
  devAccountConnectorContribution,
  devConnectorContribution,
} from "../src";

// A minimal JSON Schema subset check, covering exactly the keywords the
// contribution schemas use (type, enum, pattern, min/maxItems, maxLength,
// uniqueItems, items, properties, required, additionalProperties). The
// backend validator ignores minItems/maxLength, so the rules that matter at
// runtime are also expressed through enum, pattern, maxItems, uniqueItems and
// additionalProperties.
function valid(schema: any, value: unknown): boolean {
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
    if (schema.items && !value.every((v) => valid(schema.items, v)))
      return false;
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

const publicConfig = devConnectorContribution.configSchema;
const accountConfig = devAccountConnectorContribution.configSchema;
const item = (id: string, kind: string) => ({ id, kind });

test("limits carry the agreed values", () => {
  assert.equal(PER_PAGE, 1000);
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
  assert.equal(MAX_READINESS_LOOKUPS, 100);
});

test("dev config accepts user, org and article items", () => {
  assert.ok(valid(publicConfig, { items: [item("user:ben", "user")] }));
  assert.ok(valid(publicConfig, { items: [item("org:devteam_1", "org")] }));
  assert.ok(
    valid(publicConfig, { items: [item("article:4294967295", "article")] }),
  );
  assert.ok(
    valid(publicConfig, {
      items: [item("user:a", "user"), item("article:1", "article")],
    }),
  );
});

test("dev config rejects empty, malformed, duplicate, oversized and extra input", () => {
  assert.ok(!valid(publicConfig, { items: [] }));
  assert.ok(!valid(publicConfig, {}));
  assert.ok(!valid(publicConfig, { items: [item("user:Ben", "user")] }));
  assert.ok(
    !valid(publicConfig, { items: [item(`user:${"a".repeat(31)}`, "user")] }),
  );
  assert.ok(
    valid(publicConfig, { items: [item(`user:${"a".repeat(30)}`, "user")] }),
  );
  for (const id of [
    "article:0",
    "article:012",
    "article:abc",
    "tag:x",
    "article:12345678901",
    "user:",
    "user:ben ",
  ]) {
    assert.ok(
      !valid(publicConfig, { items: [item(id, "article")] }),
      `should reject ${id}`,
    );
  }
  const many = Array.from({ length: 501 }, (_, i) =>
    item(`article:${i + 1}`, "article"),
  );
  assert.ok(!valid(publicConfig, { items: many }));
  assert.ok(valid(publicConfig, { items: many.slice(0, 500) }));
  assert.ok(
    !valid(publicConfig, {
      items: [item("user:ben", "user"), item("user:ben", "user")],
    }),
  );
  assert.ok(
    !valid(publicConfig, { items: [item("user:ben", "user")], extra: 1 }),
  );
  assert.ok(
    !valid(publicConfig, {
      items: [{ id: "user:ben", kind: "user", extra: 1 }],
    }),
  );
  assert.ok(!valid(publicConfig, { items: [item("user:ben", "tag")] }));
});

test("dev_account config accepts an empty list and article items only", () => {
  assert.ok(valid(accountConfig, { items: [], includeUnpublished: false }));
  assert.ok(valid(accountConfig, { items: [] }));
  assert.ok(valid(accountConfig, { includeUnpublished: true }));
  assert.ok(
    valid(accountConfig, {
      items: [item("article:42", "article")],
      includeUnpublished: false,
    }),
  );
});

test("dev_account config rejects user and org items and a non-boolean flag", () => {
  assert.ok(!valid(accountConfig, { items: [item("user:ben", "user")] }));
  assert.ok(!valid(accountConfig, { items: [item("org:team", "org")] }));
  assert.ok(!valid(accountConfig, { items: [], includeUnpublished: "no" }));
  assert.ok(!valid(accountConfig, { items: [], includeUnpublished: 0 }));
  assert.ok(!valid(accountConfig, { items: [], extra: true }));
  const many = Array.from({ length: 501 }, (_, i) =>
    item(`article:${i + 1}`, "article"),
  );
  assert.ok(!valid(accountConfig, { items: many }));
});

test("the id pattern admits only kind-qualified ids", () => {
  const re = new RegExp(DEV_ID_PATTERN);
  assert.ok(re.test("user:ben"));
  assert.ok(re.test("org:abc_9"));
  assert.ok(re.test("article:9999999999"));
  assert.ok(!re.test("article:10000000000"));
  assert.ok(!re.test("article:0"));
  assert.ok(!re.test("USER:ben"));
  assert.ok(!re.test("user:ben\n"));
});

test("selection action inputs", () => {
  const [browse, search, describe] = devConnectorContribution.actions;
  assert.ok(valid(browse.inputSchema, {}));
  assert.ok(valid(browse.inputSchema, { containerId: null }));
  assert.ok(valid(browse.inputSchema, { containerId: "user:ben" }));
  assert.ok(
    valid(browse.inputSchema, { containerId: "org:team", cursor: "x" }),
  );
  assert.ok(!valid(browse.inputSchema, { containerId: "article:1" }));
  assert.ok(!valid(browse.inputSchema, { cursor: "x".repeat(4097) }));
  assert.ok(valid(search.inputSchema, { query: "rust" }));
  assert.ok(!valid(search.inputSchema, { query: "" }));
  assert.ok(!valid(search.inputSchema, { query: "x".repeat(301) }));
  assert.ok(valid(search.inputSchema, { query: "x".repeat(300) }));
  assert.ok(!valid(search.inputSchema, {}));
  assert.ok(valid(describe.inputSchema, { ids: ["user:ben", "article:7"] }));
  assert.ok(!valid(describe.inputSchema, { ids: [] }));
  assert.ok(!valid(describe.inputSchema, { ids: ["tag:x"] }));
  assert.ok(
    !valid(describe.inputSchema, {
      ids: Array.from({ length: 101 }, (_, i) => `article:${i + 1}`),
    }),
  );
});
