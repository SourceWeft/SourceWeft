import assert from "node:assert/strict";
import { test } from "vitest";
import type { DeepAgentTurnOutcome } from "../agent";
import { applyPayloadPolicyToRecord } from "../../llm-observability/payload-policy";
import { buildTraceOutput } from "./observability";

// The end-trace output carries the finalized `toolCalls`, whose ARGUMENTS have
// no result-type marker for the generic redactor to key on. A private tool
// (memory, chat_search / chat_read) must be stripped structurally in
// buildTraceOutput before the trace is written — and must stay stripped through
// the audit payload policy in both preview and full modes.

const MEMORY_SENTINEL = "SENTINEL-trace-memory";
const HISTORY_SENTINEL = "SENTINEL-trace-other-chat";

function outcomeWithPrivateToolCalls(): DeepAgentTurnOutcome {
  return {
    assistantContent: "Done.",
    finishReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    reasoning: null,
    reasoningSegments: [],
    toolCalls: [
      {
        id: "mem-1",
        tool: "memory_save",
        input: { content: MEMORY_SENTINEL, scope: "user" },
        output: {
          type: "memory_tool_result",
          ok: true,
          memory: { content: MEMORY_SENTINEL },
        },
        status: "completed",
        latencyMs: 3,
        error: null,
        sequence: 1,
      },
      {
        id: "hist-1",
        tool: "chat_read",
        input: { thread_id: "t_other", cursor: HISTORY_SENTINEL },
        output: {
          type: "chat_history_result",
          kind: "read",
          messages: [{ role: "user", content: HISTORY_SENTINEL }],
        },
        status: "completed",
        latencyMs: 5,
        error: null,
        sequence: 2,
      },
      {
        id: "search-1",
        tool: "search_sources",
        input: { query: "invoice" },
        output: { pages: 2 },
        status: "completed",
        latencyMs: 4,
        error: null,
        sequence: 3,
      },
    ],
    retrievalCalls: [],
    citations: [],
    availableCitations: [],
  } as unknown as DeepAgentTurnOutcome;
}

test("buildTraceOutput strips a private tool's arguments and result, fail-closed", () => {
  const output = buildTraceOutput(outcomeWithPrivateToolCalls());
  const serialized = JSON.stringify(output);
  assert.equal(serialized.includes(MEMORY_SENTINEL), false);
  assert.equal(serialized.includes(HISTORY_SENTINEL), false);

  const calls = output.toolCalls as Array<Record<string, unknown>>;
  const memory = calls.find((call) => call.tool === "memory_save")!;
  assert.equal("input" in memory, false);
  assert.equal("error" in memory, false);
  // Numeric ordering/latency fields survive (they carry no text).
  assert.equal(memory.sequence, 1);
  assert.equal(memory.latencyMs, 3);
  assert.deepEqual(memory.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  const history = calls.find((call) => call.tool === "chat_read")!;
  assert.equal("input" in history, false);
  assert.deepEqual(history.output, {
    type: "chat_history_result",
    redacted: true,
  });
  // A non-private tool keeps its arguments and result for the admin trace.
  const search = calls.find((call) => call.tool === "search_sources")!;
  assert.deepEqual(search.input, { query: "invoice" });
  assert.deepEqual(search.output, { pages: 2 });
});

for (const mode of ["preview", "full"] as const) {
  test(`the ${mode}-mode audit payload of the trace output carries no private text`, () => {
    const record = applyPayloadPolicyToRecord(
      buildTraceOutput(outcomeWithPrivateToolCalls()),
      mode,
    );
    const serialized = JSON.stringify(record);
    assert.equal(serialized.includes(MEMORY_SENTINEL), false);
    assert.equal(serialized.includes(HISTORY_SENTINEL), false);
  });
}

test("the full-mode audit payload keeps a non-private tool's own data", () => {
  const record = applyPayloadPolicyToRecord(
    buildTraceOutput(outcomeWithPrivateToolCalls()),
    "full",
  );
  assert.ok(JSON.stringify(record).includes("invoice"));
});
