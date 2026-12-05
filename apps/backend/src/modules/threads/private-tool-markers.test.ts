import assert from "node:assert/strict";
import { test } from "vitest";
import { BROWSER_TOOL_RESULT_TYPE } from "@sourceweft/contracts/browser";
import { CHAT_HISTORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/chat-history";
import { MEMORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/memory";
import { PRIVATE_TOOL_RESULT_MARKERS } from "./private-tool-redaction";
import { redactPrivateToolResult } from "../../shared/model-gateway/private-prompt-blocks";
import { redactValue } from "../llm-observability/redaction";

// The private result markers live as literal copies in three redactors — the
// backend set (private-tool-redaction), the gateway string redactor (observe/
// redact.ts) and the generic observability redactor (llm-observability/
// redaction.ts) — because the gateway package cannot import contracts. This
// pins every copy to the contracts constants, so a new result type cannot be
// added to one and silently missed by another.

const CONTRACT_MARKERS = new Set([
  MEMORY_TOOL_RESULT_TYPE,
  CHAT_HISTORY_TOOL_RESULT_TYPE,
  BROWSER_TOOL_RESULT_TYPE,
]);

test("the backend private-tool marker set equals the contracts constants", () => {
  assert.deepEqual(new Set(PRIVATE_TOOL_RESULT_MARKERS), CONTRACT_MARKERS);
});

test("the gateway string redactor recognizes exactly the contracts markers", () => {
  for (const marker of CONTRACT_MARKERS) {
    const text = `{"type":"${marker}","secret":"S-${marker}"}`;
    assert.equal(
      redactPrivateToolResult(text),
      `{"type":"${marker}","redacted":true}`,
    );
  }
  // A result type that is not one of the contracts markers is left intact.
  const foreign = '{"type":"search_sources_result","secret":"keep"}';
  assert.equal(redactPrivateToolResult(foreign), foreign);
});

test("the generic observability redactor recognizes exactly the contracts markers", () => {
  for (const marker of CONTRACT_MARKERS) {
    assert.deepEqual(redactValue({ type: marker, secret: "S" }), {
      type: marker,
      redacted: true,
    });
  }
  // A non-private result object passes through unchanged.
  assert.deepEqual(redactValue({ type: "search_sources_result", keep: 1 }), {
    type: "search_sources_result",
    keep: 1,
  });
});
