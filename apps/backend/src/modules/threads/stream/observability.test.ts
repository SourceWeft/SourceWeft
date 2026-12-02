import { ToolCallLimitExceededError } from "langchain";
import assert from "node:assert/strict";
import { test } from "vitest";
import { ModelGatewayError } from "../../../shared/model-gateway/errors";
import { ContentError } from "../../content/errors";
import { toContentError } from "../../content/model-gateway-error";
import { applyPayloadPolicyToRecord } from "../../llm-observability/payload-policy";
import type { DeepAgentTurnOutcome } from "../agent/turn/runner";
import { buildTraceOutput, toObservationError } from "./observability";

const INPUT_SENTINEL = "SENTINEL-trace-memory-input";
const OUTPUT_SENTINEL = "SENTINEL-trace-memory-output";
const ERROR_SENTINEL = "SENTINEL-trace-memory-error";

function outcomeWithToolCalls(toolCalls: unknown[]): DeepAgentTurnOutcome {
  return {
    assistantContent: "ok",
    finishReason: "stop",
    usage: {},
    reasoning: undefined,
    reasoningSegments: [],
    toolCalls,
    retrievalCalls: [],
    renderBlocks: [],
    meteredLlmCalls: [],
    citations: [],
    availableCitations: [],
  } as unknown as DeepAgentTurnOutcome;
}

test("buildTraceOutput strips memory tool call arguments, result and error", () => {
  const outcome = outcomeWithToolCalls([
    {
      id: "mem-1",
      tool: "memory_save",
      status: "completed",
      input: { content: INPUT_SENTINEL, scope: "user" },
      output: {
        type: "memory_tool_result",
        ok: true,
        memory: { id: "m_1", scope: "user", content: OUTPUT_SENTINEL },
      },
      error: ERROR_SENTINEL,
    },
    {
      id: "s-1",
      tool: "search_sources",
      status: "completed",
      input: { query: "invoice" },
      output: { pages: 1 },
    },
  ]);

  const output = buildTraceOutput(outcome);
  const serialized = JSON.stringify(output);
  assert.equal(serialized.includes(INPUT_SENTINEL), false);
  assert.equal(serialized.includes(OUTPUT_SENTINEL), false);
  assert.equal(serialized.includes(ERROR_SENTINEL), false);

  const calls = output.toolCalls as Record<string, unknown>[];
  const memoryCall = calls.find((call) => call.tool === "memory_save");
  assert.equal(memoryCall?.id, "mem-1");
  assert.equal(memoryCall?.status, "completed");
  assert.deepEqual(memoryCall?.input, {});
  assert.deepEqual(memoryCall?.output, {
    type: "memory_tool_result",
    redacted: true,
  });
  assert.equal("error" in (memoryCall ?? {}), false);

  // An unrelated tool call is left exactly as it was.
  const searchCall = calls.find((call) => call.tool === "search_sources");
  assert.deepEqual(searchCall?.input, { query: "invoice" });
  assert.deepEqual(searchCall?.output, { pages: 1 });
});

test("the memory text never survives the trace payload policy in preview or full mode", () => {
  const output = buildTraceOutput(
    outcomeWithToolCalls([
      {
        id: "mem-1",
        tool: "memory_save",
        status: "completed",
        input: { content: INPUT_SENTINEL },
        output: {
          type: "memory_tool_result",
          memory: { content: OUTPUT_SENTINEL },
        },
        error: ERROR_SENTINEL,
      },
    ]),
  );

  for (const mode of ["preview", "full"] as const) {
    const record = applyPayloadPolicyToRecord(output, mode);
    const serialized = JSON.stringify(record);
    assert.equal(serialized.includes(INPUT_SENTINEL), false, mode);
    assert.equal(serialized.includes(OUTPUT_SENTINEL), false, mode);
    assert.equal(serialized.includes(ERROR_SENTINEL), false, mode);
  }
});

test("stream observations preserve safe configuration failures", () => {
  const gatewayError = new ModelGatewayError({
    code: "CONFIGURATION",
    message: "No ready target: private-provider private-secret",
  });
  for (const source of [
    gatewayError,
    new Error("MiddlewareError", { cause: gatewayError }),
    {
      error: {
        code: "CONFIGURATION",
        message: gatewayError.message,
        retryable: false,
      },
    },
  ]) {
    const mapped = toContentError(source);
    const error = toObservationError(source);
    assert.equal(error.code, "MODEL_CONFIGURATION_ERROR");
    assert.equal(error.statusCode, 503);
    assert.equal(error.message, mapped.message);
    assert.doesNotMatch(error.message, /private-provider|private-secret/);
  }
  const existing = new ContentError(
    403,
    "THREAD_FORBIDDEN",
    "Thread access denied",
  );
  assert.equal(toObservationError(existing), existing);
});

test("typed global tool budgets remain safe and distinct at the terminal error boundary", () => {
  const source = new ToolCallLimitExceededError(
    301,
    20,
    300,
    48,
    "private-tool-name",
  );
  for (const candidate of [
    source,
    new Error("private-wrapper", { cause: source }),
  ]) {
    const mapped = toObservationError(candidate);
    assert.equal(mapped.code, "AGENT_TOOL_BUDGET_EXCEEDED");
    assert.equal(mapped.statusCode, 409);
    assert.equal(mapped.recoverable, false);
    assert.deepEqual(mapped.details, { scope: "thread", retryable: false });
    assert.doesNotMatch(mapped.message, /private/);
  }
  assert.notEqual(
    toObservationError(new Error("Tool call limit exceeded")).code,
    "AGENT_TOOL_BUDGET_EXCEEDED",
  );
});
