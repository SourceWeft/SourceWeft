// @vitest-environment jsdom

import { createElement, type PropsWithChildren, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { BROWSER_TOOL_NAMES } from "@sourceweft/contracts/browser";
import { button, mountWithIntl, unmountAll } from "@/test/react";
import type { MessageVersion, VersionedMessageGroup } from "./types";

// Scrolling is unrelated; keep the real `./message-response` so the remote-image
// guard actually runs. The markdown renderer is stubbed to pull the first
// `![alt](src)` out of the text and hand it to the `img` override — the surface
// Issue #810 (I3) guards.
vi.mock("@sourceweft/ui-web/components/ai-elements/conversation", () => ({
  Conversation: ({ children }: PropsWithChildren) => <div>{children}</div>,
  ConversationContent: ({ children }: PropsWithChildren) => (
    <div>{children}</div>
  ),
  ConversationKeyboardAnchor: () => null,
  ConversationScrollButton: () => null,
}));
vi.mock("@sourceweft/ui-web/components/ai-elements/message", async (original) => {
  const actual =
    await original<
      typeof import("@sourceweft/ui-web/components/ai-elements/message")
    >();
  return {
    ...actual,
    MessageResponse: (props: {
      children?: string;
      components?: {
        img?: (input: { alt?: string; src?: string }) => ReactNode;
      };
    }) => {
      const match = /!\[([^\]]*)\]\(([^)]+)\)/.exec(props.children ?? "");
      const rendered = match
        ? props.components?.img?.({ alt: match[1], src: match[2] })
        : null;
      return createElement("div", null, rendered);
    },
  };
});

import { MessageList } from "./message-list";

afterEach(unmountAll);

const REMOTE_IMAGE = "![leak](https://evil.example/pixel.png?d=secret)";

function answerVersion(
  overrides: Partial<MessageVersion> = {},
): MessageVersion {
  return {
    id: "assistant-1",
    content: REMOTE_IMAGE,
    renderBlocks: [{ id: "answer-1", type: "text", text: REMOTE_IMAGE }],
    ...overrides,
  };
}

function assistantGroups(
  version: MessageVersion,
): VersionedMessageGroup[] {
  return [
    {
      groupId: "assistant",
      role: "assistant",
      latestVersionId: version.id,
      versions: [version],
    },
  ];
}

// The pagination hole (Issue #810, I3): the loaded window holds NO browser tool
// call, but the whole thread has one (in an unloaded older page), so the server
// signal must still block the remote image.
test("a paginated browser chat with no loaded browser call blocks a remote image", async () => {
  await mountWithIntl(
    <MessageList messageGroups={assistantGroups(answerVersion())} threadUsedBrowser />,
  );
  expect(document.body.querySelector("img")).toBe(null);
  expect(document.body.textContent).toContain("evil.example");
  expect(button("Load image")).toBeTruthy();
});

test("a chat that never used a browser auto-loads remote images", async () => {
  await mountWithIntl(
    <MessageList
      messageGroups={assistantGroups(answerVersion())}
      threadUsedBrowser={false}
    />,
  );
  const img = document.body.querySelector("img");
  expect(img).toBeTruthy();
  expect(img?.getAttribute("src")).toBe(
    "https://evil.example/pixel.png?d=secret",
  );
});

// The loaded-window scan still holds during the first browser turn, before any
// refetch gives the server signal: a browser tool call in the loaded window
// blocks the image even though `threadUsedBrowser` is unknown (undefined).
test("a loaded browser tool call blocks the image even with no server signal", async () => {
  const version = answerVersion({
    toolCalls: [
      {
        id: "call-browser-1",
        tool: BROWSER_TOOL_NAMES[0],
        status: "completed",
        input: {},
        output: null,
        error: null,
        latencyMs: 5,
      },
    ],
  });
  await mountWithIntl(<MessageList messageGroups={assistantGroups(version)} />);
  expect(document.body.querySelector("img")).toBe(null);
  expect(button("Load image")).toBeTruthy();
});

// The sub-agent task prompt is model-authored markdown; it must be guarded the
// same as the reply (Issue #810, I3). Here a `task` delegation carries a remote
// image in its brief.
test("the sub-agent delegate prompt blocks a remote image in a browser chat", async () => {
  const version = answerVersion({
    content: "",
    renderBlocks: [{ id: "task-block", type: "tool", toolCallId: "call-task-1" }],
    toolCalls: [
      {
        id: "call-task-1",
        tool: "task",
        status: "completed",
        input: { subagent_type: "general-purpose", description: REMOTE_IMAGE },
        output: null,
        error: null,
        latencyMs: 10,
      },
    ],
  });
  await mountWithIntl(
    <MessageList messageGroups={assistantGroups(version)} threadUsedBrowser />,
  );
  expect(document.body.querySelector("img")).toBe(null);
  expect(button("Load image")).toBeTruthy();
});
