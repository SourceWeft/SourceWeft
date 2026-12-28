import assert from "node:assert/strict";
import test from "node:test";
import {
  editThreadRequestSchema,
  startThreadTurnRequestSchema,
  streamThreadRequestSchema,
} from "../src/stream";

/**
 * Tool keys are open-ended by design: `buildRuntimeTools` treats every
 * non-reserved key as a tool name, which is how connector and capability tools
 * — whose names are not known when this schema is written — reach the turn.
 * The schema must therefore preserve unknown keys rather than strip or reject
 * them. (The guard that used to reject the removed `webSearchEnabled` /
 * `artifact` keys was dropped once every client had migrated; such a key now
 * survives as an inert runtime-tool entry.)
 */
test("streamThreadRequestSchema preserves unknown tool keys", () => {
  const result = streamThreadRequestSchema.safeParse({
    mode: "send",
    content: "hello",
    tools: {
      search_notion_pages: { enabled: true, connectorId: "conn_1" },
      some_future_capability_tool: { enabled: true },
    },
  });

  assert.equal(result.success, true);
  if (!result.success) {
    return;
  }
  assert.deepEqual(result.data.tools?.some_future_capability_tool, {
    enabled: true,
  });
});

test("streamThreadRequestSchema accepts canonical empty skillIds", () => {
  const result = streamThreadRequestSchema.safeParse({
    tools: { skillIds: [] },
  });

  assert.equal(result.success, true);
  if (!result.success) {
    return;
  }
  assert.deepEqual(result.data.tools?.skillIds, []);
});

test("streamThreadRequestSchema accepts canonical tool selections across modes", () => {
  const tools = {
    skillIds: ["builtin:image-generate"],
    web_search: { enabled: true },
    generate_image: { enabled: true },
  };

  for (const mode of ["send", "edit", "refresh"] as const) {
    const result = streamThreadRequestSchema.safeParse({
      mode,
      ...(mode === "refresh" ? {} : { content: "hello" }),
      tools,
    });
    assert.equal(result.success, true, `expected ${mode} mode to accept tools`);
  }
});

test("streamThreadRequestSchema accepts canonical web_search selection", () => {
  const result = streamThreadRequestSchema.safeParse({
    tools: { web_search: { enabled: true } },
  });

  assert.equal(result.success, true);
  if (!result.success) {
    return;
  }
  assert.deepEqual(result.data.tools?.web_search, { enabled: true });
});

test("streamThreadRequestSchema keeps catchall support for dynamic MCP tool keys", () => {
  const result = streamThreadRequestSchema.safeParse({
    tools: { mcp__github__create_issue: { enabled: true } },
  });

  assert.equal(result.success, true);
  if (!result.success) {
    return;
  }
  assert.deepEqual(result.data.tools?.mcp__github__create_issue, {
    enabled: true,
  });
});

const webPage = (overrides: Record<string, unknown> = {}) => ({
  url: "https://example.com/a?token=1",
  title: "A page",
  text: "body",
  kind: "page",
  truncated: false,
  ...overrides,
});

test("stream, start-turn and edit requests accept web pages", () => {
  const webPages = [webPage(), webPage({ kind: "selection", title: "" })];
  for (const schema of [
    streamThreadRequestSchema,
    startThreadTurnRequestSchema,
    editThreadRequestSchema,
  ]) {
    const result = schema.safeParse({
      content: "hi",
      webPages,
      idempotencyKey: "key-1",
      title: "t",
    });
    assert.equal(result.success, true);
    assert.deepEqual(
      result.success ? (result.data as { webPages?: unknown }).webPages : null,
      webPages,
    );
  }
});

test("web pages are limited in count and total length", () => {
  const parse = (webPages: unknown[]) =>
    streamThreadRequestSchema.safeParse({ webPages }).success;
  assert.equal(parse([webPage(), webPage(), webPage(), webPage()]), false);
  const half = webPage({ text: "x".repeat(30_001) });
  assert.equal(parse([half, half]), false);
  assert.equal(parse([webPage({ text: "x".repeat(60_000) })]), true);
});

test("web pages must come from http or https", () => {
  for (const url of ["file:///etc/passwd", "chrome://settings", "nonsense"]) {
    assert.equal(
      streamThreadRequestSchema.safeParse({ webPages: [webPage({ url })] })
        .success,
      false,
      url,
    );
  }
});

test("onScreen accepts a viewing reference, a side panel, or neither", () => {
  assert.equal(
    streamThreadRequestSchema.safeParse({
      onScreen: { viewing: { kind: "source", id: "src_1" } },
    }).success,
    true,
  );
  assert.equal(
    streamThreadRequestSchema.safeParse({
      onScreen: { sidePanel: { version: 1, canRead: ["text"] } },
    }).success,
    true,
  );
  assert.equal(streamThreadRequestSchema.safeParse({}).success, true);
});

test("onScreen rejects a title or url smuggled onto the side panel", () => {
  assert.equal(
    streamThreadRequestSchema.safeParse({
      onScreen: {
        sidePanel: { version: 1, canRead: [], title: "Product Hunt" },
      },
    }).success,
    false,
  );
});
