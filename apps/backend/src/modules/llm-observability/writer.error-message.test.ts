import assert from "node:assert/strict";
import { test, vi } from "vitest";

// The writer reaches the database and the model-gateway private-prompt redactor;
// stub the heavy edges so the pure `safeErrorMessage` logic can be unit-tested.
vi.mock("@sourceweft/db", () => ({
  db: {},
  llmAuditAccessLogs: {},
  llmGenerations: {},
  llmSpans: {},
  llmTraces: {},
}));
vi.mock("../../shared/logger", () => ({ logger: { warn: vi.fn() } }));

const { safeErrorMessage } = await import("./writer");

test("a metadata-only feature stores no error message text", () => {
  // An error can quote the failed request (private chat text), so it is dropped
  // entirely for a metadata-only feature — only the error code survives upstream.
  assert.equal(
    safeErrorMessage("provider rejected: <private chat text>", "metadata_only"),
    null,
  );
  assert.equal(safeErrorMessage(null, "metadata_only"), null);
});

test("other modes keep the prompt-block-stripped message", () => {
  assert.equal(safeErrorMessage("boom", "preview"), "boom");
  assert.equal(safeErrorMessage("boom", "full"), "boom");
  assert.equal(safeErrorMessage("boom", undefined), "boom");
  assert.equal(safeErrorMessage(null, undefined), null);
  assert.equal(safeErrorMessage(undefined, "preview"), null);
});

test("an error message that IS a private tool result is redacted whole", () => {
  // A provider error can echo back a tool result replayed in the failed request;
  // if that result is a private memory or chat-history result it is replaced.
  const SENTINEL = "SENTINEL-error-other-chat";
  const chatResult = JSON.stringify({
    type: "chat_history_result",
    kind: "read",
    ok: true,
    messages: [{ role: "user", content: `${SENTINEL} ${"x".repeat(11_000)}` }],
  });
  const redacted = safeErrorMessage(chatResult, "full");
  assert.equal(redacted?.includes(SENTINEL), false);
  assert.equal(redacted, '{"type":"chat_history_result","redacted":true}');

  const memoryResult = JSON.stringify({
    type: "memory_tool_result",
    ok: true,
    memory: { content: SENTINEL },
  });
  assert.equal(
    safeErrorMessage(memoryResult, "preview"),
    '{"type":"memory_tool_result","redacted":true}',
  );

  // An ordinary error that merely mentions a marker is left intact.
  const ordinary = `request failed; see memory_tool_result docs for ${SENTINEL}`;
  assert.equal(safeErrorMessage(ordinary, "full"), ordinary);
});
