import assert from "node:assert/strict";
import { test } from "vitest";
import {
  isPrivateToolName,
  privateResultTypeFromText,
  privateToolResultType,
  redactPrivateToolCallEntry,
  redactPrivateToolsFromAssistantMetadata,
  redactPrivateToolsFromSsePayload,
} from "./private-tool-redaction";

const SENTINEL = "SENTINEL-private-sse";

test("privateResultTypeFromText: anchored prefix and bounded non-canonical fallback", () => {
  const SENT = "SENTINEL-detect";
  // Canonical (what the tools emit): matched by the anchored prefix, any size.
  assert.equal(
    privateResultTypeFromText(
      `{"type":"chat_history_result","messages":[{"content":"${SENT} ${"x".repeat(50_000)}"}]}`,
    ),
    "chat_history_result",
  );
  // Non-canonical serializations, caught by the bounded parse behind the prefix:
  const nonCanonical = [
    `{\n  "type": "memory_tool_result",\n  "memory": "${SENT}"\n}`, // pretty-printed + space
    `{"ok":true,"type":"memory_tool_result","memory":"${SENT}"}`, // type not first
    `${" ".repeat(20)}{"type":"chat_history_result","x":"${SENT}"}`, // >8 leading spaces
  ];
  for (const text of nonCanonical) {
    assert.ok(privateResultTypeFromText(text), text.slice(0, 24));
    assert.equal(
      privateResultTypeFromText(text) === "memory_tool_result" ||
        privateResultTypeFromText(text) === "chat_history_result",
      true,
    );
  }
  // A mere mention, a non-result object, and a huge non-result are all left alone.
  assert.equal(
    privateResultTypeFromText(`the memory_tool_result docs mention ${SENT}`),
    undefined,
  );
  assert.equal(
    privateResultTypeFromText(
      JSON.stringify({ type: "something_else", memory_tool_result: SENT }),
    ),
    undefined,
  );
  assert.equal(
    privateResultTypeFromText(
      `${"x".repeat(70_000)} memory_tool_result ${SENT}`,
    ),
    undefined,
  );
  // Scope narrowing: chat markers only.
  const chatOnly = new Set(["chat_history_result"]);
  assert.equal(
    privateResultTypeFromText(
      `{"ok":true,"type":"memory_tool_result"}`,
      chatOnly,
    ),
    undefined,
  );
});

test("redactPrivateToolCallEntry keeps only id/tool/status + numeric fields", () => {
  const redacted = redactPrivateToolCallEntry({
    id: "c1",
    tool: "chat_read",
    status: "completed",
    sequence: 4,
    latencyMs: 12,
    input: { thread_id: "t", cursor: "SECRET" },
    output: { messages: [{ content: "SECRET" }] },
    error: "SECRET",
    mcpDisplay: { serverName: "SECRET" },
  }) as Record<string, unknown>;
  assert.deepEqual(redacted, {
    id: "c1",
    tool: "chat_read",
    status: "completed",
    sequence: 4,
    latencyMs: 12,
    output: { type: "chat_history_result", redacted: true },
  });
  // A non-numeric sequence/latency would be text, so it is dropped, not kept.
  const coerced = redactPrivateToolCallEntry({
    id: "c2",
    tool: "memory_save",
    sequence: "SECRET",
    latencyMs: "SECRET",
  }) as Record<string, unknown>;
  assert.equal("sequence" in coerced, false);
  assert.equal("latencyMs" in coerced, false);
  // A non-private tool entry is returned untouched.
  const other = { id: "s1", tool: "search_sources", input: { q: "x" } };
  assert.equal(redactPrivateToolCallEntry(other), other);
});

function sse(data: Record<string, unknown>) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

test("the memory, chat-history and browser tools own the redaction", () => {
  assert.equal(isPrivateToolName("memory_save"), true);
  assert.equal(isPrivateToolName("memory_forget"), true);
  assert.equal(isPrivateToolName("chat_search"), true);
  assert.equal(isPrivateToolName("chat_read"), true);
  for (const name of [
    "browser_tabs",
    "browser_navigate",
    "browser_read",
    "browser_scroll",
    "browser_wait",
    "browser_screenshot",
    "browser_handoff",
  ]) {
    assert.equal(isPrivateToolName(name), true, name);
  }
  assert.equal(isPrivateToolName("search_sources"), false);
  assert.equal(isPrivateToolName(undefined), false);
});

test("each tool keeps its own neutral result type", () => {
  assert.equal(privateToolResultType("memory_save"), "memory_tool_result");
  assert.equal(privateToolResultType("memory_forget"), "memory_tool_result");
  assert.equal(privateToolResultType("chat_search"), "chat_history_result");
  assert.equal(privateToolResultType("chat_read"), "chat_history_result");
  assert.equal(privateToolResultType("browser_read"), "browser_tool_result");
  assert.equal(
    privateToolResultType("browser_screenshot"),
    "browser_tool_result",
  );
  assert.equal(privateToolResultType("search_sources"), undefined);
});

test("a browser_read result event is stripped and wears the browser marker", () => {
  const payload = sse({
    type: "tool-call-result",
    id: "br-1",
    tool: "browser_read",
    input: { tabId: 3, page: 1 },
    output: {
      type: "browser_tool_result",
      ok: true,
      action: "read",
      text: `<browser_page url="https://bank.example/account" title="Balance">${SENTINEL}</browser_page>`,
    },
    latencyMs: 9,
    toolCall: {
      id: "br-1",
      tool: "browser_read",
      input: { tabId: 3, page: 1 },
      output: { text: SENTINEL },
      status: "completed",
    },
  });
  const redacted = redactPrivateToolsFromSsePayload(payload);
  assert.equal(redacted.includes(SENTINEL), false);
  assert.equal(redacted.includes("bank.example"), false);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal(parsed.tool, "browser_read");
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "browser_tool_result",
    redacted: true,
  });
  assert.deepEqual(parsed.toolCall, {
    id: "br-1",
    tool: "browser_read",
    status: "completed",
    output: { type: "browser_tool_result", redacted: true },
  });
});

test("a serialized browser result with no tool name is caught by its prefix", () => {
  // The history sanitizer meets a tool result message that carries the browser
  // page text but no recognizable tool name; the anchored prefix on the
  // `JSON.stringify`-d result still identifies it, at any size.
  const page = `<browser_page url="https://x.example" title="X">${"y".repeat(40_000)}</browser_page>`;
  assert.equal(
    privateResultTypeFromText(
      `{"type":"browser_tool_result","ok":true,"action":"read","text":"${page}"}`,
    ),
    "browser_tool_result",
  );
});

test("a memory tool result event is stripped of arguments and result", () => {
  const payload = sse({
    type: "tool-call-result",
    id: "mem-1",
    tool: "memory_save",
    input: { content: SENTINEL, scope: "user" },
    output: {
      type: "memory_tool_result",
      ok: true,
      action: "added",
      memory: { id: "m_1", scope: "user", content: SENTINEL },
    },
    latencyMs: 5,
    toolCall: {
      id: "mem-1",
      tool: "memory_save",
      input: { content: SENTINEL },
      output: { memory: { content: SENTINEL } },
      status: "completed",
    },
  });
  const redacted = redactPrivateToolsFromSsePayload(payload);
  assert.equal(redacted.includes(SENTINEL), false);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal(parsed.type, "tool-call-result");
  assert.equal(parsed.tool, "memory_save");
  assert.equal(parsed.id, "mem-1");
  assert.equal(parsed.latencyMs, 5);
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  assert.deepEqual(parsed.toolCall, {
    id: "mem-1",
    tool: "memory_save",
    status: "completed",
    output: { type: "memory_tool_result", redacted: true },
  });
  assert.ok(redacted.endsWith("\n\n"));
});

test("a chat_read result event is stripped and wears the chat-history marker", () => {
  const payload = sse({
    type: "tool-call-result",
    id: "hist-1",
    tool: "chat_read",
    input: { thread_id: "t_9" },
    output: {
      type: "chat_history_result",
      kind: "read",
      ok: true,
      header: "historical reference",
      threadId: "t_9",
      title: "Other chat",
      link: "/dashboard/chat/t_9",
      messages: [{ role: "user", content: SENTINEL, createdAt: "2026-01-01" }],
      nextCursor: null,
    },
    latencyMs: 7,
    toolCall: {
      id: "hist-1",
      tool: "chat_read",
      input: { thread_id: "t_9" },
      output: { messages: [{ content: SENTINEL }] },
      status: "completed",
    },
  });
  const redacted = redactPrivateToolsFromSsePayload(payload);
  assert.equal(redacted.includes(SENTINEL), false);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal(parsed.type, "tool-call-result");
  assert.equal(parsed.tool, "chat_read");
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "chat_history_result",
    redacted: true,
  });
  assert.deepEqual(parsed.toolCall, {
    id: "hist-1",
    tool: "chat_read",
    status: "completed",
    output: { type: "chat_history_result", redacted: true },
  });
});

test("a memory tool start event (arguments) is stripped", () => {
  const payload = sse({
    type: "tool-call-start",
    id: "mem-2",
    tool: "memory_forget",
    input: { id: "m_9" },
    toolCall: { id: "mem-2", tool: "memory_forget", input: { id: "m_9" } },
  });
  const redacted = redactPrivateToolsFromSsePayload(payload);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "memory_tool_result",
    redacted: true,
  });
});

test("a streamed chat_search argument delta is stripped like any other event", () => {
  // `tool-input-delta` streams the arguments as the model types them (the
  // search `query`), so the replay path must strip it too. It keys on `tool`,
  // so every tool event — delta, start, result, end — is covered the same way.
  const payload = sse({
    type: "tool-input-delta",
    id: "hist-3",
    tool: "chat_search",
    input: { query: SENTINEL },
    toolCall: {
      id: "hist-3",
      tool: "chat_search",
      input: { query: SENTINEL },
    },
  });
  const redacted = redactPrivateToolsFromSsePayload(payload);
  assert.equal(redacted.includes(SENTINEL), false);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal(parsed.type, "tool-input-delta");
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "chat_history_result",
    redacted: true,
  });
});

test("assistant metadata redaction strips private calls but keeps content-free blocks", () => {
  // The private text lives only in the private tool's call/trace-part arguments
  // and result. Other assistant metadata carries none of it: a render block
  // only references the tool call by id, and these tools make no thinking step,
  // so those pass through untouched while the private payload is stripped.
  const metadata: Record<string, unknown> = {
    toolCalls: [
      {
        id: "mem-1",
        tool: "memory_save",
        input: { content: SENTINEL },
        output: { memory: { content: SENTINEL } },
        status: "completed",
      },
      {
        id: "hist-1",
        tool: "chat_read",
        input: { thread_id: "t_9" },
        output: { messages: [{ content: SENTINEL }] },
        status: "completed",
      },
      {
        id: "s-1",
        tool: "search_sources",
        input: { query: "invoice" },
        output: { pages: 1 },
        status: "completed",
      },
    ],
    traceParts: [
      {
        kind: "tool",
        tool: "chat_search",
        output: { results: [{ snippet: SENTINEL }] },
      },
    ],
    renderBlocks: [{ id: "tool-mem-1", type: "tool", toolCallId: "mem-1" }],
    thinkingSteps: [{ id: "x", title: "Searching sources", items: [] }],
    finishReason: "stop",
  };
  const out = redactPrivateToolsFromAssistantMetadata(metadata);
  assert.equal(JSON.stringify(out).includes(SENTINEL), false);
  const calls = out.toolCalls as Record<string, unknown>[];
  const memory = calls.find((call) => call.tool === "memory_save");
  assert.deepEqual(memory?.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  const history = calls.find((call) => call.tool === "chat_read");
  assert.deepEqual(history?.output, {
    type: "chat_history_result",
    redacted: true,
  });
  const search = calls.find((call) => call.tool === "search_sources");
  assert.deepEqual(search?.output, { pages: 1 });
  // Reference-only render blocks, unrelated thinking steps and scalars survive.
  assert.deepEqual(out.renderBlocks, metadata.renderBlocks);
  assert.deepEqual(out.thinkingSteps, metadata.thinkingSteps);
  assert.equal(out.finishReason, "stop");
});

test("another tool's event, heartbeats and finish frames are untouched", () => {
  const other = sse({
    type: "tool-call-result",
    id: "s-1",
    tool: "search_sources",
    input: { query: "invoice" },
    output: { pages: 1 },
  });
  assert.equal(redactPrivateToolsFromSsePayload(other), other);

  const finish = sse({ type: "finish", finishReason: "stop" });
  assert.equal(redactPrivateToolsFromSsePayload(finish), finish);

  assert.equal(
    redactPrivateToolsFromSsePayload(": heartbeat\n\n"),
    ": heartbeat\n\n",
  );
  assert.equal(redactPrivateToolsFromSsePayload("not sse"), "not sse");
});
