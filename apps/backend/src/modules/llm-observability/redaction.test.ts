import assert from "node:assert/strict";
import { test } from "vitest";
import { redactHeaders, redactValue, REDACTED_VALUE } from "./redaction";

test("redacts sensitive keys recursively without mutating input", () => {
  const input = {
    apiKey: "sk-secret",
    nested: {
      password: "pw",
      keep: "visible",
      items: [{ accessToken: "token" }, { name: "ok" }],
    },
  };

  const output = redactValue(input) as typeof input;

  assert.equal(output.apiKey, REDACTED_VALUE);
  assert.equal(output.nested.password, REDACTED_VALUE);
  assert.equal(output.nested.keep, "visible");
  assert.equal(output.nested.items[0]?.accessToken, REDACTED_VALUE);
  assert.equal(output.nested.items[1]?.name, "ok");
  assert.equal(input.apiKey, "sk-secret");
});

test("redacts headers case-insensitively", () => {
  const headers = redactHeaders({
    Authorization: "Bearer secret",
    "X-Trace-Id": "trace_1",
    Cookie: "session=secret",
  });

  assert.equal(headers?.Authorization, REDACTED_VALUE);
  assert.equal(headers?.Cookie, REDACTED_VALUE);
  assert.equal(headers?.["X-Trace-Id"], "trace_1");
});

test("replaces a memory tool result whole, as an object and as a string", () => {
  const SENTINEL = "SENTINEL-memory-9b2c";
  const object = redactValue({
    output: {
      type: "memory_tool_result",
      ok: true,
      action: "added",
      memory: { id: "m", scope: "user", content: SENTINEL },
    },
  }) as { output: Record<string, unknown> };
  assert.deepEqual(object.output, {
    type: "memory_tool_result",
    redacted: true,
  });

  const asString = redactValue(
    JSON.stringify({
      type: "memory_tool_result",
      memory: { content: SENTINEL },
    }),
  );
  assert.equal(JSON.stringify(asString).includes(SENTINEL), false);
});

test("replaces a chat-history tool result whole, as an object and as a string", () => {
  const SENTINEL = "SENTINEL-other-chat-7f3a";
  const object = redactValue({
    output: {
      type: "chat_history_result",
      kind: "read",
      ok: true,
      threadId: "t_other",
      messages: [{ role: "user", content: SENTINEL, createdAt: "2026-01-01" }],
      nextCursor: null,
    },
  }) as { output: Record<string, unknown> };
  assert.deepEqual(object.output, {
    type: "chat_history_result",
    redacted: true,
  });

  // A large (~12k) chat_read result as a serialized tool-message string.
  const asString = redactValue(
    JSON.stringify({
      type: "chat_history_result",
      kind: "read",
      ok: true,
      messages: [{ content: `${SENTINEL} ${"x".repeat(11_000)}` }],
    }),
  );
  assert.equal(JSON.stringify(asString).includes(SENTINEL), false);
});

test("does not redact token usage counters", () => {
  const output = redactValue({
    cacheReadTokens: 10,
    cacheWriteTokens: 20,
    cachedTokensTotal: 25,
    inputTokens: 30,
    outputTokens: 40,
    totalTokens: 70,
    sessionId: "thread-1",
    byokProvider: "openai",
    accessToken: "secret-token",
  }) as Record<string, unknown>;

  assert.equal(output.cacheReadTokens, 10);
  assert.equal(output.cacheWriteTokens, 20);
  assert.equal(output.cachedTokensTotal, 25);
  assert.equal(output.inputTokens, 30);
  assert.equal(output.outputTokens, 40);
  assert.equal(output.totalTokens, 70);
  assert.equal(output.sessionId, "thread-1");
  assert.equal(output.byokProvider, "openai");
  assert.equal(output.accessToken, REDACTED_VALUE);
});
