import assert from "node:assert/strict";
import { test, vi } from "vitest";

// Spy on the span sink so we can assert the MIDDLEWARE (not only the pure
// helper) writes the redacted payload to startSpan / endSpan. The rest of the
// observability module is kept real.
vi.mock("../../../llm-observability", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, startSpan: vi.fn(), endSpan: vi.fn() };
});

const { startSpan, endSpan } = await import("../../../llm-observability");
const {
  createSourceWeftToolObservabilityMiddleware,
  observabilityToolPayload,
} = await import("./tool-observability");

// The tool span's input and output are admin-readable, so for a private tool
// the payload written to the span must be a neutral marker, never the tool's
// arguments or result. Each family keeps a distinct marker; memory's is
// unchanged from before chat-history was added.

test("a memory tool span carries the neutral memory marker, not the memory text", () => {
  const SENTINEL = "SENTINEL-span-memory";
  const input = { content: SENTINEL, scope: "user" };
  const output = {
    type: "memory_tool_result",
    ok: true,
    memory: { content: SENTINEL },
  };
  assert.deepEqual(observabilityToolPayload("memory_save", input), {
    redacted: "memory",
  });
  assert.deepEqual(observabilityToolPayload("memory_forget", output), {
    redacted: "memory",
  });
  assert.equal(
    JSON.stringify(observabilityToolPayload("memory_save", input)).includes(
      SENTINEL,
    ),
    false,
  );
});

test("a chat-history tool span carries the neutral chat-history marker", () => {
  const SENTINEL = "SENTINEL-span-other-chat";
  const input = { query: SENTINEL };
  const output = {
    type: "chat_history_result",
    kind: "read",
    messages: [{ content: SENTINEL }],
  };
  assert.deepEqual(observabilityToolPayload("chat_search", input), {
    redacted: "chat_history",
  });
  assert.deepEqual(observabilityToolPayload("chat_read", output), {
    redacted: "chat_history",
  });
  assert.equal(
    JSON.stringify(observabilityToolPayload("chat_read", output)).includes(
      SENTINEL,
    ),
    false,
  );
});

test("a browser tool span carries the neutral browser marker, not the page text", () => {
  const SENTINEL = "SENTINEL-span-browser";
  const input = { tabId: 1, url: `https://x.example/${SENTINEL}` };
  const output = {
    type: "browser_tool_result",
    ok: true,
    action: "read",
    text: `<browser_page url="https://x.example" title="X">${SENTINEL}</browser_page>`,
  };
  for (const name of [
    "browser_tabs",
    "browser_navigate",
    "browser_read",
    "browser_scroll",
    "browser_wait",
    "browser_screenshot",
    "browser_handoff",
  ]) {
    assert.deepEqual(observabilityToolPayload(name, input), {
      redacted: "browser",
    });
  }
  assert.equal(
    JSON.stringify(observabilityToolPayload("browser_read", output)).includes(
      SENTINEL,
    ),
    false,
  );
});

test("a read_current_page span carries the neutral current-page marker, whatever the result shape", () => {
  const SENTINEL = "SENTINEL-span-current-page";
  const input = { want: "text", reason: `quote ${SENTINEL}` };
  const outputs: unknown[] = [
    JSON.stringify({
      type: "current_page_result",
      pages: [{ kind: "page", text: SENTINEL }],
    }),
    { type: "current_page_result", pages: [{ text: SENTINEL }] },
    // A screenshot comes back as content blocks, not a marked JSON string.
    [
      { type: "text", text: SENTINEL },
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${SENTINEL}` },
      },
    ],
    `read_current_page: declined. ${SENTINEL}`,
  ];
  assert.deepEqual(observabilityToolPayload("read_current_page", input), {
    redacted: "current_page",
  });
  for (const output of outputs) {
    assert.deepEqual(observabilityToolPayload("read_current_page", output), {
      redacted: "current_page",
    });
  }
});

test("a non-private tool's span payload is passed through untouched", () => {
  const payload = { query: "invoice", pages: 3 };
  assert.equal(observabilityToolPayload("search_sources", payload), payload);
});

test("the middleware writes the redacted payload to the tool span start and end", async () => {
  vi.mocked(startSpan).mockReset();
  vi.mocked(endSpan).mockReset();
  const SENTINEL = "SENTINEL-span-middleware";
  const middleware = createSourceWeftToolObservabilityMiddleware({
    context: { subagentType: null },
    traceContext: {
      traceId: "tr-1",
      teamId: "team-1",
      workspaceId: "ws-1",
      parentSpanId: "parent-1",
    },
  });
  const wrapToolCall = middleware.wrapToolCall;
  if (typeof wrapToolCall !== "function") {
    throw new Error("Expected wrapToolCall hook");
  }

  await wrapToolCall(
    {
      toolCall: {
        name: "chat_read",
        id: "call-1",
        args: { thread_id: "t", cursor: SENTINEL },
      },
    } as never,
    (async () => ({
      type: "chat_history_result",
      kind: "read",
      ok: true,
      messages: [{ role: "user", content: SENTINEL }],
    })) as never,
  );

  const startArg = vi.mocked(startSpan).mock.calls[0]![0] as Record<
    string,
    unknown
  >;
  assert.deepEqual(startArg.input, { redacted: "chat_history" });
  assert.equal(JSON.stringify(startArg).includes(SENTINEL), false);

  const endArg = vi.mocked(endSpan).mock.calls[0]![0] as Record<
    string,
    unknown
  >;
  assert.deepEqual(endArg.output, { redacted: "chat_history" });
  assert.equal(JSON.stringify(endArg).includes(SENTINEL), false);
});
