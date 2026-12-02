import assert from "node:assert/strict";
import { test } from "vitest";
import { observabilityToolPayload } from "./tool-observability";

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

test("a non-private tool's span payload is passed through untouched", () => {
  const payload = { query: "invoice", pages: 3 };
  assert.equal(observabilityToolPayload("search_sources", payload), payload);
});
