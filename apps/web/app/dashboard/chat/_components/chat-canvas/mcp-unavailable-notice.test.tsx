// @vitest-environment jsdom
import { createElement } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import {
  MCP_UNAVAILABLE_METADATA_KEY,
  MCP_UNAVAILABLE_STEP_ID,
} from "@sourceweft/contracts";
import { buildMessageRenderState } from "./message-render-state";
import { McpUnavailableNotice } from "./mcp-unavailable-notice";
import { mountWithIntl, unmountAll } from "@/test/react";

afterEach(unmountAll);

test("the notice names the servers the reply was written without", async () => {
  const view = await mountWithIntl(
    createElement(McpUnavailableNotice, { servers: ["Search", "Docs"] }),
  );
  const status = view.container.querySelector('[role="status"]')!;
  assert.match(status.textContent ?? "", /could not be reached/);
  assert.match(status.textContent ?? "", /Search, Docs/);
});

test("an assistant message carries the unavailable servers from its recorded step", () => {
  const version = {
    id: "m1",
    content: "answer",
    createdAt: "2026-12-06T00:00:00.000Z",
    thinkingSteps: [
      {
        id: MCP_UNAVAILABLE_STEP_ID,
        title: "MCP server unavailable",
        status: "completed" as const,
        items: [],
        metadata: { [MCP_UNAVAILABLE_METADATA_KEY]: ["Search"] },
      },
    ],
  };
  const state = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version,
  });
  assert.deepEqual(state.unavailableMcpServers, ["Search"]);
  const without = buildMessageRenderState({
    isAssistantStreaming: false,
    role: "assistant",
    version: { ...version, thinkingSteps: [] },
  });
  assert.deepEqual(without.unavailableMcpServers, []);
  assert.notEqual(state.renderRevision, without.renderRevision);
});
