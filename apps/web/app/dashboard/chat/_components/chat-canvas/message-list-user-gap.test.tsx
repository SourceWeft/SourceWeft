// @vitest-environment jsdom
import assert from "node:assert/strict";
import { createContext, type PropsWithChildren } from "react";
import { afterEach, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import { MessageList } from "./message-list";

vi.mock("@sourceweft/ui-web/components/ai-elements/conversation", () => ({
  Conversation: ({ children }: PropsWithChildren) => <div>{children}</div>,
  ConversationContent: ({ children }: PropsWithChildren) => (
    <div>{children}</div>
  ),
  ConversationKeyboardAnchor: () => null,
  ConversationScrollButton: () => null,
}));
vi.mock("./message-response", () => ({
  CitationAwareMessageResponse: ({ children }: PropsWithChildren) => (
    <div>{children}</div>
  ),
  RemoteImageGuardContext: createContext(false),
}));

afterEach(unmountAll);

const groups = [
  {
    groupId: "user",
    role: "user" as const,
    latestVersionId: "message-1",
    versions: [{ id: "message-1", content: "hi" }],
  },
  {
    groupId: "assistant",
    role: "assistant" as const,
    latestVersionId: "message-2",
    versions: [{ id: "message-2", content: "Hello" }],
  },
];

function toolbarOf(container: HTMLElement, messageId: string) {
  const message = container.querySelector(
    `[data-chat-message-id="${messageId}"]`,
  );
  assert.ok(message, `message ${messageId} is rendered`);
  const toolbar = message.lastElementChild;
  assert.ok(toolbar, "the message has a toolbar row");
  return toolbar;
}

test("the user message's hidden action row takes no height, so it leaves no gap above the reply", async () => {
  const { container } = await mountWithIntl(
    <MessageList messageGroups={groups} />,
  );
  const classes = toolbarOf(container, "message-1").classList;
  assert.ok(classes.contains("-mb-7"), "its height is cancelled");
  assert.ok(classes.contains("z-10"), "it stays clickable above the reply");
});

test("the reply keeps its own action row in the flow", async () => {
  const { container } = await mountWithIntl(
    <MessageList messageGroups={groups} />,
  );
  assert.equal(
    toolbarOf(container, "message-2").classList.contains("-mb-7"),
    false,
  );
});
