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
