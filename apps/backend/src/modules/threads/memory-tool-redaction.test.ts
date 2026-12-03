import assert from "node:assert/strict";
import { test } from "vitest";
import {
  isMemoryToolName,
  redactMemoryFromAssistantMetadata,
  redactMemoryFromSsePayload,
  redactMemoryToolCallEntry,
} from "./memory-tool-redaction";

const SENTINEL = "SENTINEL-memory-sse";

test("a single memory tool-call entry is stripped of arguments, result and error", () => {
  const entry = redactMemoryToolCallEntry({
    id: "mem-1",
    tool: "memory_save",
    status: "completed",
    input: { content: SENTINEL, scope: "user" },
    output: { type: "memory_tool_result", memory: { content: SENTINEL } },
    error: SENTINEL,
  }) as Record<string, unknown>;
  assert.equal(JSON.stringify(entry).includes(SENTINEL), false);
  assert.equal(entry.id, "mem-1");
  assert.equal(entry.tool, "memory_save");
  assert.equal(entry.status, "completed");
  assert.deepEqual(entry.input, {});
  assert.deepEqual(entry.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  assert.equal("error" in entry, false);
});

test("a non-memory tool-call entry passes through the per-entry redactor untouched", () => {
  const entry = {
    id: "s-1",
    tool: "search_sources",
    status: "completed",
    input: { query: "invoice" },
    output: { pages: 1 },
  };
  assert.equal(redactMemoryToolCallEntry(entry), entry);
});

function sse(data: Record<string, unknown>) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

test("the memory tools own the redaction", () => {
  assert.equal(isMemoryToolName("memory_save"), true);
  assert.equal(isMemoryToolName("memory_forget"), true);
  assert.equal(isMemoryToolName("search_sources"), false);
  assert.equal(isMemoryToolName(undefined), false);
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
  const redacted = redactMemoryFromSsePayload(payload);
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

test("a memory tool start event (arguments) is stripped", () => {
  const payload = sse({
    type: "tool-call-start",
    id: "mem-2",
    tool: "memory_forget",
    input: { id: "m_9" },
    toolCall: { id: "mem-2", tool: "memory_forget", input: { id: "m_9" } },
  });
  const redacted = redactMemoryFromSsePayload(payload);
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

test("a streamed memory-argument delta is stripped like any other memory event", () => {
  // `tool-input-delta` streams the arguments as the model types them (the
  // `content`), so the replay path must strip it too. It keys on `tool`, so
  // every tool event — delta, start, result, end — is covered the same way.
  const payload = sse({
    type: "tool-input-delta",
    id: "mem-3",
    tool: "memory_save",
    input: { content: SENTINEL },
    toolCall: {
      id: "mem-3",
      tool: "memory_save",
      input: { content: SENTINEL },
    },
  });
  const redacted = redactMemoryFromSsePayload(payload);
  assert.equal(redacted.includes(SENTINEL), false);
  const parsed = JSON.parse(redacted.slice("data: ".length)) as Record<
    string,
    unknown
  >;
  assert.equal(parsed.type, "tool-input-delta");
  assert.equal("input" in parsed, false);
  assert.deepEqual(parsed.output, {
    type: "memory_tool_result",
    redacted: true,
  });
});

test("assistant metadata redaction strips memory calls but keeps content-free blocks", () => {
  // The memory text lives only in the memory tool's call/trace-part arguments
  // and result. Other assistant metadata carries none of it: a render block
  // only references the tool call by id, and memory tools make no thinking
  // step, so those pass through untouched while the memory payload is stripped.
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
        tool: "memory_save",
        output: { memory: { content: SENTINEL } },
      },
    ],
    renderBlocks: [{ id: "tool-mem-1", type: "tool", toolCallId: "mem-1" }],
    thinkingSteps: [{ id: "x", title: "Searching sources", items: [] }],
    finishReason: "stop",
  };
  const out = redactMemoryFromAssistantMetadata(metadata);
  assert.equal(JSON.stringify(out).includes(SENTINEL), false);
  const search = (out.toolCalls as Record<string, unknown>[]).find(
    (call) => call.tool === "search_sources",
  );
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
  assert.equal(redactMemoryFromSsePayload(other), other);

  const finish = sse({ type: "finish", finishReason: "stop" });
  assert.equal(redactMemoryFromSsePayload(finish), finish);

  assert.equal(
    redactMemoryFromSsePayload(": heartbeat\n\n"),
    ": heartbeat\n\n",
  );
  assert.equal(redactMemoryFromSsePayload("not sse"), "not sse");
});
