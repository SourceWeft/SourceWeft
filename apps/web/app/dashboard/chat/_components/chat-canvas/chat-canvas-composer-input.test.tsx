// @vitest-environment jsdom
// The thread composer keeps no saved draft, so remounting it loses the input.
import assert from "node:assert/strict";
import { act, createElement, type ComponentProps } from "react";
import { afterEach, test, vi } from "vitest";
import { flush, mountWithIntl, unmountAll, withIntl } from "@/test/react";
import { ChatCanvas } from "./chat-canvas-root";

vi.mock("./message-list", () => ({ MessageList: () => null }));
vi.mock("../local-conversation-status", () => ({
  useLocalOperationStatus: () => ({ blocked: false }),
}));
vi.mock("../../../../../lib/analytics-events", () => ({
  trackChatMessageSent: vi.fn(),
  trackSkillSelected: vi.fn(),
  trackSourceAttached: vi.fn(),
}));

afterEach(unmountAll);

const props: ComponentProps<typeof ChatCanvas> = {
  mode: "thread",
  sourcesVisible: true,
  messageRecoveryKey: "thread-1",
  workspaceId: "workspace",
  onSendMessage: vi.fn(),
};

function editor(container: HTMLElement) {
  const node = container.querySelector<HTMLElement>(
    '[data-prompt-input-editor="true"]',
  );
  assert.ok(node, "editor rendered");
  return node;
}

async function paste(node: HTMLElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  await act(async () => {
    node.dispatchEvent(event);
  });
  await flush();
}

test("a thread title change keeps what the user is typing", async () => {
  const view = await mountWithIntl(createElement(ChatCanvas, props));
  await paste(editor(view.container), "half written");
  assert.equal(editor(view.container).textContent, "half written");

  await view.render(
    withIntl(
      // The canvas no longer takes the title; passed so a regression that keys
      // the composer on it again is caught.
      createElement(ChatCanvas, {
        ...props,
        ...({ threadTitle: "Quarterly numbers" } as object),
      }),
    ),
  );
  await flush();

  assert.equal(editor(view.container).textContent, "half written");
});

test("another thread starts with an empty composer", async () => {
  const view = await mountWithIntl(createElement(ChatCanvas, props));
  await paste(editor(view.container), "for thread one");

  await view.render(
    withIntl(
      createElement(ChatCanvas, { ...props, messageRecoveryKey: "thread-2" }),
    ),
  );
  await flush();

  assert.equal(editor(view.container).textContent, "");
});
