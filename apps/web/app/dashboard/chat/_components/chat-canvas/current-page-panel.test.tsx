// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  button,
  buttons,
  click,
  flush,
  mountWithIntl,
  unmountAll,
  withIntl,
} from "@/test/react";
import {
  noteRunSentHere,
  onScreenForSend,
  receivePageReadResult,
  resetPageReadStateForTests,
  setPageReadHost,
  setPageReadKinds,
} from "@/lib/on-screen";
import {
  CurrentPagePanel,
  resetCurrentPagePhasesForTests,
} from "./current-page-panel";
import type { CurrentPageItem } from "./current-page-request";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function setAncestors(ancestors: string[] | undefined) {
  Object.defineProperty(window.location, "ancestorOrigins", {
    configurable: true,
    value: ancestors,
  });
}

const item: CurrentPageItem = {
  request: {
    type: "current_page_request",
    schemaVersion: 1,
    id: "page:int-1:call-1",
    toolCallId: "call-1",
    interruptId: "int-1",
    want: "text",
    reason: "To see the list",
  },
  assistantMessageId: "assistant-1",
  threadRunId: "run-db-1",
  runKey: "run-1",
  toolCall: {
    id: "call-1",
    tool: "read_current_page",
    input: {},
    output: null,
    latencyMs: 0,
    status: "approval_requested",
    error: null,
  },
};

let pins: string[];
let reads: Array<{ id: string; pinId: string; want: string }>;

beforeEach(() => {
  setAncestors([EXTENSION]);
  setPageReadKinds(["text"]);
  pins = [];
  reads = [];
  setPageReadHost({
    pin: (pinId) => pins.push(pinId),
    read: (message) => reads.push(message),
  });
});
afterEach(async () => {
  await unmountAll();
  setAncestors(undefined);
  resetPageReadStateForTests();
  resetCurrentPagePhasesForTests();
});

function sendHere() {
  noteRunSentHere("run-1", {
    onScreen: onScreenForSend({ panelVisible: false }),
  });
}

function panel(
  props: Partial<Parameters<typeof CurrentPagePanel>[0]> & {
    onResume?: ReturnType<typeof vi.fn>;
  } = {},
) {
  return (
    <CurrentPagePanel
      canRead={["text"]}
      inExtension
      items={[item]}
      onNotWaiting={vi.fn()}
      onResume={props.onResume ?? vi.fn()}
      onUpload={vi.fn().mockResolvedValue({ captureId: "cap-1" })}
      {...props}
    />
  );
}

it("the same request is handled once across re-renders", async () => {
  sendHere();
  const onResume = vi.fn();
  const onUpload = vi.fn().mockResolvedValue({ captureId: "cap-1" });
  const mounted = await mountWithIntl(panel({ onResume, onUpload }));
  await mounted.render(withIntl(panel({ onResume, onUpload })));
  await mounted.unmount();
  const again = await mountWithIntl(panel({ onResume, onUpload }));

  expect(reads).toEqual([
    { id: expect.any(String), pinId: pins[0], want: "text" },
  ]);
  // No card while it reads by itself.
  expect(buttons("Skip", again.container)).toHaveLength(0);

  receivePageReadResult({
    type: "sourceweft:page-read-result",
    version: 1,
    id: reads[0]!.id,
    status: "ok",
    pages: [
      {
        kind: "page",
        url: "https://www.producthunt.com/",
        title: "Product Hunt",
        text: "Today",
        truncated: false,
      },
    ],
  });
  await flush(5);
  expect(onUpload).toHaveBeenCalledOnce();
  expect(onResume).toHaveBeenCalledExactlyOnceWith({
    item,
    resume: {
      decisions: [],
      currentPage: { status: "ok", captureId: "cap-1", interruptId: "int-1" },
    },
  });
});

it("a reload offers the card instead", async () => {
  // Nothing was sent from this page instance.
  const { container } = await mountWithIntl(panel());
  expect(reads).toHaveLength(0);
  expect(container.textContent).toContain("To see the list");
  expect(buttons("Read page", container)).toHaveLength(1);
  expect(buttons("Skip", container)).toHaveLength(1);
});

it("reads the page in front when the card's button is pressed", async () => {
  const onResume = vi.fn();
  await mountWithIntl(panel({ onResume }));
  await click(button("Read page"));
  expect(pins).toHaveLength(1);
  expect(reads).toEqual([
    { id: expect.any(String), pinId: pins[0], want: "text" },
  ]);
  receivePageReadResult({
    type: "sourceweft:page-read-result",
    version: 1,
    id: reads[0]!.id,
    status: "declined",
  });
  await flush(5);
  expect(onResume).toHaveBeenCalledExactlyOnceWith({
    item,
    resume: {
      decisions: [],
      currentPage: { status: "declined", interruptId: "int-1" },
    },
  });
});

it("skip resumes as declined", async () => {
  const onResume = vi.fn();
  const { container } = await mountWithIntl(panel({ onResume }));
  await click(button("Skip"));
  expect(reads).toHaveLength(0);
  expect(onResume).toHaveBeenCalledExactlyOnceWith({
    item,
    resume: {
      decisions: [],
      currentPage: { status: "declined", interruptId: "int-1" },
    },
  });
  expect(buttons("Skip", container)).toHaveLength(0);
});

it("an upload failure resumes as failed", async () => {
  sendHere();
  const onResume = vi.fn();
  await mountWithIntl(
    panel({ onResume, onUpload: vi.fn().mockRejectedValue(new Error("x")) }),
  );
  receivePageReadResult({
    type: "sourceweft:page-read-result",
    version: 1,
    id: reads[0]!.id,
    status: "ok",
    pages: [
      {
        kind: "page",
        url: "https://a.b/",
        title: "A",
        text: "t",
        truncated: false,
      },
    ],
  });
  await flush(5);
  expect(onResume).toHaveBeenCalledExactlyOnceWith({
    item,
    resume: {
      decisions: [],
      currentPage: { status: "failed", interruptId: "int-1" },
    },
  });
});

it("shows the card when the side panel does not answer", async () => {
  sendHere();
  const onResume = vi.fn();
  const { container } = await mountWithIntl(
    panel({ onResume, answerTimeoutMs: 10 }),
  );
  expect(buttons("Skip", container)).toHaveLength(0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await flush(5);
  expect(onResume).not.toHaveBeenCalled();
  expect(buttons("Skip", container)).toHaveLength(1);
  expect(buttons("Read page", container)).toHaveLength(1);
});

it("outside the side panel offers only Skip, and says where to read it", async () => {
  setAncestors(undefined);
  const { container } = await mountWithIntl(
    panel({ canRead: [], inExtension: false }),
  );
  expect(buttons("Read page", container)).toHaveLength(0);
  expect(buttons("Skip", container)).toHaveLength(1);
  expect(container.textContent).toContain("side panel");
});

it("an extension that cannot read pages offers only Skip", async () => {
  const { container } = await mountWithIntl(panel({ canRead: [] }));
  expect(buttons("Read page", container)).toHaveLength(0);
  expect(buttons("Skip", container)).toHaveLength(1);
});
