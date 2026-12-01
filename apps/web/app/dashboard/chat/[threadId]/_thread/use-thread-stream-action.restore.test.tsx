// @vitest-environment jsdom

// A message the server never accepted goes back to the composer whole, and a
// send never resets what the user is typing (the composer clears itself on its
// own submit).
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { afterEach, beforeEach, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import type { ChatMessageItem } from "../streaming-assistant-state";
import {
  useThreadStreamAction,
  type ThreadStreamActionInput,
} from "./use-thread-stream-action";

const mocks = vi.hoisted(() => ({
  runChatStream: vi.fn(),
  localReady: true,
}));
vi.mock("../chat-stream-runner", () => ({
  runChatStream: mocks.runChatStream,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("../../../../../lib/sdk", () => ({
  contentClient: { getActiveThreadRun: vi.fn() },
}));
vi.mock("../../_components/local-conversation-status", () => ({
  useLocalConversationStatus: () => ({
    ready: mocks.localReady,
    message: null,
  }),
}));
vi.mock("../../../../../lib/local-availability-events", () => ({
  reportLocalAvailabilityError: vi.fn(),
}));

let messages: ChatMessageItem[] = [];
const restoreComposerInput = vi.fn();
const setComposerResetKey = vi.fn();
let latest: ReturnType<typeof useThreadStreamAction>;

function Harness() {
  latest = useThreadStreamAction({
    attachReattach: {
      handleAttachFailure: vi.fn(),
      noteAttachProgress: vi.fn(),
      noteAttachSucceeded: vi.fn(),
      noteStreamStart: vi.fn(),
    },
    catalogKindEnabled: {} as never,
    clearAttachedRunKeyIfCurrent: () => {},
    clearEditingState: () => {},
    clearRunIfCurrent: () => {},
    currentUserId: null,
    librarySources: [],
    loadThreadMessages: async () => {},
    markRunStarted: () => {},
    markRunTerminal: () => {},
    messages,
    restoreComposerInput,
    searchEnabled: false,
    selectedByokModels: {},
    selectedModels: {} as never,
    setArtifactsRefreshKey: () => {},
    setComposerInitialInput: () => {},
    // Not part of the hook any more; passed so a regression that brings the
    // composer reset back is caught.
    ...({ setComposerResetKey } as object),
    setMessages: (updater) => {
      messages = updater(messages);
    },
    setStreamingAssistantSnapshot: () => {},
    setWorkfilesRefreshKey: () => {},
    streamWithSelectedLlm: false,
    thinkingSettings: {} as never,
    threadId: "thread-1",
    updateActiveRunIfCurrent: () => {},
    updateChatSourceCount: () => {},
    updateChatTitle: () => {},
    workspaceId: "workspace-1",
  });
  return null;
}

const images = [
  {
    dataUrl: "data:image/png;base64,aGk=",
    fileName: "chart.png",
    mimeType: "image/png" as const,
  },
];

async function run(input: ThreadStreamActionInput) {
  await mountWithIntl(createElement(Harness));
  await act(async () => latest.streamThreadAction(input));
}

beforeEach(() => {
  messages = [];
  mocks.localReady = true;
  mocks.runChatStream.mockReset();
  restoreComposerInput.mockClear();
  setComposerResetKey.mockClear();
});
afterEach(unmountAll);

for (const mode of ["send", "edit"] as const) {
  test(`a failed ${mode} with no server user message restores the text and images`, async () => {
    mocks.runChatStream.mockRejectedValue(new Error("rejected"));

    await run({
      mode,
      content: "look at this",
      images,
      userMessageId: mode === "edit" ? "user-1" : undefined,
    });

    assert.deepEqual(restoreComposerInput.mock.calls, [
      [{ content: "look at this", images }],
    ]);
  });
}

test("a failed image-only send restores the images", async () => {
  mocks.runChatStream.mockRejectedValue(new Error("rejected"));

  await run({ mode: "send", content: "", images });

  assert.deepEqual(restoreComposerInput.mock.calls, [
    [{ content: "", images }],
  ]);
});

test("a send refused because the computer is unavailable restores the message", async () => {
  mocks.localReady = false;

  await run({ mode: "send", content: "hello", images });

  assert.equal(mocks.runChatStream.mock.calls.length, 0);
  assert.deepEqual(restoreComposerInput.mock.calls, [
    [{ content: "hello", images }],
  ]);
});

test("a refused first-turn send is left to its own recovery", async () => {
  mocks.localReady = false;
  const onBlocked = vi.fn();

  await run({ mode: "send", content: "hello", onBlocked });

  assert.equal(onBlocked.mock.calls.length, 1);
  assert.equal(restoreComposerInput.mock.calls.length, 0);
});

test("a queued replay that lost the 409 race is re-queued, not restored", async () => {
  const { throwStreamRequestError } = await import("./message-normalizers");
  const error = await throwStreamRequestError(
    new Response("{}", { status: 409 }),
  ).catch((cause: unknown) => cause);
  mocks.runChatStream.mockRejectedValue(error);

  await run({
    mode: "send",
    content: "queued",
    onRunAlreadyActive: () => {},
  });

  assert.equal(restoreComposerInput.mock.calls.length, 0);
});

for (const mode of ["send", "edit", "resume"] as const) {
  test(`starting a ${mode} does not reset the composer`, async () => {
    mocks.runChatStream.mockResolvedValue({ receivedFinishEvent: true });

    await run({ mode, content: mode === "resume" ? undefined : "next" });

    assert.equal(mocks.runChatStream.mock.calls.length, 1);
    assert.equal(setComposerResetKey.mock.calls.length, 0);
    assert.equal(restoreComposerInput.mock.calls.length, 0);
  });
}
