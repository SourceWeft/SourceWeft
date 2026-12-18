import assert from "node:assert/strict";
import { test } from "vitest";
import { BROWSER_TOOL_RESULT_TYPE } from "@sourceweft/contracts/browser";
import { CHAT_HISTORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/chat-history";
import { MEMORY_TOOL_RESULT_TYPE } from "@sourceweft/contracts/memory";
import {
  CURRENT_PAGE_RESULT_TYPE,
  READ_CURRENT_PAGE_TOOL_NAME,
} from "@sourceweft/contracts/on-screen";
import {
  PRIVATE_TOOL_RESULT_MARKERS,
  redactPrivateToolsFromAssistantMetadata,
  redactPrivateToolsFromSsePayload,
} from "./private-tool-redaction";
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
  CURRENT_PAGE_RESULT_TYPE,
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

// read_current_page (#793): the page beside the side panel is the person's own,
// exactly like a browser_* result. Another member sees that the tool ran, with
// no title, url, text or reason.
test("a workspace viewer sees only that the tool ran", () => {
  const SECRET = "SENTINEL-current-page";
  const metadata = redactPrivateToolsFromAssistantMetadata({
    toolCalls: [
      {
        id: "call-page",
        tool: READ_CURRENT_PAGE_TOOL_NAME,
        status: "completed",
        input: { want: "text", reason: `summarize ${SECRET}` },
        output: {
          type: CURRENT_PAGE_RESULT_TYPE,
          status: "ok",
          pages: [
            { title: SECRET, url: `https://${SECRET}.example`, chars: 42 },
          ],
        },
      },
    ],
    traceParts: [
      {
        kind: "tool",
        tool: READ_CURRENT_PAGE_TOOL_NAME,
        toolCallId: "call-page",
        input: { reason: SECRET },
        output: { type: CURRENT_PAGE_RESULT_TYPE, pages: [{ title: SECRET }] },
      },
    ],
  });
  assert.equal(JSON.stringify(metadata).includes(SECRET), false);
  assert.deepEqual(metadata.toolCalls, [
    {
      id: "call-page",
      tool: READ_CURRENT_PAGE_TOOL_NAME,
      status: "completed",
      output: { type: CURRENT_PAGE_RESULT_TYPE, redacted: true },
    },
  ]);

  const sse = redactPrivateToolsFromSsePayload(
    `data: ${JSON.stringify({
      type: "tool-finished",
      tool: READ_CURRENT_PAGE_TOOL_NAME,
      input: { reason: SECRET },
      output: `{"type":"${CURRENT_PAGE_RESULT_TYPE}","pages":[{"text":"${SECRET}"}]}`,
    })}\n\n`,
  );
  assert.equal(sse.includes(SECRET), false);
  assert.ok(sse.includes(`"redacted":true`));
});
