import assert from "node:assert/strict";
import { test } from "vitest";
import {
  isMemoryToolName,
  redactMemoryFromSsePayload,
} from "./memory-tool-redaction";

const SENTINEL = "SENTINEL-memory-sse";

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
  assert.deepEqual(parsed.output, { type: "memory_tool_result", redacted: true });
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
  assert.deepEqual(parsed.output, { type: "memory_tool_result", redacted: true });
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

  assert.equal(redactMemoryFromSsePayload(": heartbeat\n\n"), ": heartbeat\n\n");
  assert.equal(redactMemoryFromSsePayload("not sse"), "not sse");
});
