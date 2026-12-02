import assert from "node:assert/strict";
import { test } from "vitest";
import { renderChatMarkdown, type RenderableMessage } from "./markdown";

// `RenderableMessage` is the entire data model the Markdown export renders, and
// it carries NO tool-call field by construction — so a memory or chat-history
// tool result (which lives only in a stored message's `metadata.toolCalls`) can
// never reach the export. This type assertion fails to compile if a tool-call
// field is ever added to the renderable shape, which would reopen that path.
type AssertNoToolField = RenderableMessage extends {
  toolCalls: unknown;
}
  ? "RenderableMessage must not expose tool-call data"
  : RenderableMessage extends { traceParts: unknown }
    ? "RenderableMessage must not expose trace parts"
    : true;
const _noToolField: AssertNoToolField = true;
void _noToolField;

function renderable(
  overrides: Partial<RenderableMessage> = {},
): RenderableMessage {
  return {
    role: "assistant",
    author: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    content: "Here is the answer.",
    stopped: false,
    citations: [],
    attachments: [],
    webPages: [],
    generatedImages: [],
    artifactLinks: [],
    ...overrides,
  };
}

test("the markdown export renders only message content, carrying no tool data", () => {
  const markdown = renderChatMarkdown({
    title: "Chat",
    exportedAt: new Date("2026-01-02T00:00:00.000Z"),
    timeZone: "UTC",
    locale: "en",
    messages: [
      renderable({ role: "user", content: "What did we decide?" }),
      renderable({ content: "We decided to ship." }),
    ],
  });
  assert.ok(markdown.includes("What did we decide?"));
  assert.ok(markdown.includes("We decided to ship."));
  // Nothing from a tool result could appear; the renderable shape has no slot
  // for memory text or other chats' text at all.
  assert.equal(markdown.includes("memory_tool_result"), false);
  assert.equal(markdown.includes("chat_history_result"), false);
});
