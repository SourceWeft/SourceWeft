// @vitest-environment jsdom

import { act, createElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { streamThreadRequestSchema } from "@sourceweft/contracts/stream";
import { flush, mountWithIntl, unmountAll } from "@/test/react";
import {
  pinForRun,
  resetPageReadStateForTests,
  runsSentHere,
  setPageReadHost,
  setPageReadKinds,
} from "../../../../../lib/on-screen";
import type { CitationRecord } from "../../_components/chat-canvas";
import { ChatHubProvider } from "../../_components/chat-hub-context";
import { minimalSourceItem } from "../../_components/source-types";
import { useThreadPageController } from "./use-thread-page-controller";

// Sends real requests through the controller, the stream action and the stream
// runner; what those get from the rest of the page is fixed, and the network
// is faked.

const state = vi.hoisted(() => {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    noop,
    asyncNoop,
    search: "",
    barrier: Promise.resolve() as Promise<void>,
    dashboard: {
      archivedChats: [],
      privateChats: [{ id: "thread-1", title: "Chat" }],
      sharedChats: [],
      hasWorkspaceHydrated: true,
      sourcesVisible: true,
      toggleSourcesVisible: noop,
      updateChatTitle: noop,
      updateChatSourceCount: noop,
      rememberChatPreferences: noop,
      setThreadMemoryEnabled: asyncNoop,
      memoryOverrides: new Map(),
      workspaceId: "workspace-1",
      workspaceName: "Workspace",
      workspaces: [],
    },
    layout: {
      canDockHub: true,
      canDockPreview: true,
      ready: true,
      hubDrawerOpen: false,
      setHubDrawerOpen: noop,
    },
    desktop: { mode: "inline", inlineVisible: true },
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock("../../../../../lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }),
  },
}));
vi.mock("../../../../../lib/sdk", () => ({
  contentClient: {},
  connectorsClient: { list: async () => ({ items: [] }) },
}));
vi.mock("../../../../../lib/hub-send-barrier", () => ({
  synchronizeHubBeforeSend: () => state.barrier,
}));
vi.mock("../../../../../lib/local-host-session", () => ({
  localHostHeaders: async () => ({}),
  clearLocalHostSession: () => {},
}));
vi.mock("../../../../../lib/local-availability-events", () => ({
  reportLocalAvailabilityError: vi.fn(),
}));
vi.mock("../../../../../lib/use-desktop-auth-deep-link", () => ({
  useDesktopAuthDeepLink: () => {},
}));
vi.mock("../../../_components/dashboard-chat-state", () => ({
  useDashboardChatState: () => state.dashboard,
}));
vi.mock("../../../_components/dashboard-workspace-layout", () => ({
  useWorkspaceLayout: () => state.layout,
}));
vi.mock("../../_components/use-desktop-hub-host", () => ({
  useDesktopHubHost: () => state.desktop,
}));
vi.mock("../../_components/local-conversation-status", () => ({
  useLocalConversationStatus: () => ({ ready: true, message: null }),
}));
vi.mock("./host-owned-thread", () => ({
  useUnlistedHostOwnedThread: () => ({ item: undefined, pending: false }),
}));
vi.mock("./use-thread-bootstrap", () => ({
  useThreadBootstrap: () => ({ recovery: null }),
}));
vi.mock("./use-thread-browser", () => ({ useThreadBrowser: () => null }));
vi.mock("./use-thread-room", () => ({ useThreadRoom: () => {} }));
vi.mock("./use-thread-presence", () => ({
  useThreadPresence: () => ({ presentViewers: [], typingViewers: [] }),
}));
vi.mock("./use-attach-reattach", () => {
  const value = {
    attachReattach: {
      handleAttachFailure: () => "scheduled",
      noteAttachProgress: () => {},
      noteAttachSucceeded: () => {},
      noteStreamStart: () => {},
    },
  };
  return { useAttachReattach: () => value };
});
vi.mock("./use-thread-messages", () => {
  const value = {
    messages: [],
    loadThreadMessages: state.asyncNoop,
    loadThreadMessagesWithResult: state.asyncNoop,
    mergeStreamingAssistantIntoMessages: (messages: unknown) => messages,
    setMessages: state.noop,
    setStreamingAssistantSnapshot: state.noop,
  };
  return { useThreadMessages: () => value };
});
vi.mock("./use-thread-versioning", () => {
  const value = {
    activeAssistantVersion: null,
    displayedCitations: [],
    messageGroups: [],
    pendingLatestVersionSelectionRef: { current: null },
    resetVersioningState: state.noop,
    setActiveVersionByGroup: state.noop,
  };
  return { useThreadVersioning: () => value };
});
vi.mock("./use-thread-models", () => {
  const value = {
    catalogKindEnabled: {},
    modelCatalogStatus: "ready",
    searchEnabled: false,
    selectedByokModels: {},
    selectedModels: { llm: { id: "m", capabilities: {} } },
    streamWithSelectedLlm: false,
    thinkingSettings: { mode: "auto", effort: "medium" },
  };
  return { useThreadModels: () => value };
});
vi.mock("./use-thread-sources", () => {
  const value = {
    activeMcpInstallIds: [],
    activeMcpToolIds: [],
    activeSourceIds: [],
    effectiveActiveSkillIds: [],
    librarySources: [],
    sourceSelectionReady: true,
    sourceSelectionRevision: 1,
  };
  return { useThreadSources: () => value };
});

type Controller = ReturnType<typeof useThreadPageController>;
let controller: Controller;
const router = { push: () => {}, replace: () => {} } as never;

function Page() {
  controller = useThreadPageController({
    dashboardState: state.dashboard as never,
    router,
    threadId: "thread-1",
  });
  return null;
}

const requests: Record<string, unknown>[] = [];
/** Ends the runs that are still streaming. */
let finishRuns: (() => void)[] = [];
let holdRuns = false;

function sseRun() {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(stream) {
      const finish = () => {
        stream.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: "finish", finishReason: "stop" })}\n\n`,
          ),
        );
        stream.close();
      };
      if (holdRuns) finishRuns.push(finish);
      else finish();
    },
  });
}

beforeEach(() => {
  requests.length = 0;
  finishRuns = [];
  holdRuns = false;
  state.search = "";
  state.barrier = Promise.resolve();
  state.dashboard.sourcesVisible = true;
  state.layout.canDockHub = true;
  state.layout.canDockPreview = true;
  state.desktop.mode = "inline";
  state.desktop.inlineVisible = true;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    // The server answers 400 to anything its schema refuses.
    expect(streamThreadRequestSchema.safeParse(body).error).toBeUndefined();
    requests.push(body);
    return new Response(sseRun(), { status: 200 });
  });
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
  resetPageReadStateForTests();
  setAncestors(undefined);
});

function setAncestors(ancestors: string[] | undefined) {
  Object.defineProperty(window.location, "ancestorOrigins", {
    configurable: true,
    value: ancestors,
  });
}

function mountPage() {
  return mountWithIntl(
    createElement(ChatHubProvider, null, createElement(Page)),
  );
}

async function send(content = "Add a column to this") {
  await act(async () => {
    await controller.handleSendMessage({ content });
  });
}

const openArtifact = (id: string) =>
  act(async () => controller.handleArtifactPreview({ id } as never));

const citation: CitationRecord = {
  citation: "1",
  sourceId: "source-1",
  documentId: "document-1",
  chunkId: "chunk-1",
  score: 1,
  excerpt: "",
};

test("a message carries the open artifact, and nothing once it is closed", async () => {
  await mountPage();
  await openArtifact("artifact-1");
  await send();
  await openArtifact("artifact-2");
  await send();
  await act(async () => controller.setPreviewArtifact(null));
  await send();

  expect(requests.map((request) => request.onScreen)).toEqual([
    { viewing: { kind: "artifact", id: "artifact-1" } },
    { viewing: { kind: "artifact", id: "artifact-2" } },
    undefined,
  ]);
});

test("a handler from an older render still reads what is open now", async () => {
  await mountPage();
  const older = controller.handleSendMessage;
  await openArtifact("artifact-1");
  await act(async () => older({ content: "this" }));
  expect(requests[0]?.onScreen).toEqual({
    viewing: { kind: "artifact", id: "artifact-1" },
  });
});

test("the preview is the one at pressing send, not after the Hub answers", async () => {
  await mountPage();
  await openArtifact("artifact-1");
  let hubAnswers = () => {};
  state.barrier = new Promise((resolve) => {
    hubAnswers = resolve;
  });
  let sent: Promise<void> | undefined;
  await act(async () => {
    sent = controller.handleSendMessage({ content: "this" });
  });
  await openArtifact("artifact-2");
  await act(async () => {
    hubAnswers();
    await sent;
  });
  expect(requests[0]?.onScreen).toEqual({
    viewing: { kind: "artifact", id: "artifact-1" },
  });
});

test("an artifact whose panel is hidden is not open", async () => {
  state.dashboard.sourcesVisible = false;
  await mountPage();
  await act(async () =>
    controller.setPreviewArtifact({ id: "artifact-1" } as never),
  );
  await send();
  expect(requests[0]).not.toHaveProperty("onScreen");
});

test("a sub-agent panel in the artifact's place hides it", async () => {
  state.search = "agent=child-1";
  await mountPage();
  await openArtifact("artifact-1");
  await send();
  expect(requests[0]).not.toHaveProperty("onScreen");
});

test("a source, citation or file preview is on top of the artifact panel", async () => {
  await mountPage();
  await openArtifact("artifact-1");

  await act(async () =>
    controller.handleSourcePreview(
      minimalSourceItem({ id: "source-1", title: "Source" }),
    ),
  );
  await send();
  await act(async () => controller.handleCitationClick(citation));
  await send();
  await act(async () => {
    controller.setPreviewCitation(null);
    controller.setPreviewWorkfile({ id: "file-1", path: "/a.md" } as never);
  });
  await send();

  expect(requests.map((request) => request.onScreen)).toEqual([
    { viewing: { kind: "source", id: "source-1" } },
    { viewing: { kind: "citation", id: "chunk-1" } },
    { viewing: { kind: "workfile", id: "file-1" } },
  ]);
});

test("a citation that is not from a source names nothing", async () => {
  await mountPage();
  await openArtifact("artifact-1");
  for (const other of [
    { ...citation, externalUri: "https://example.com/a" },
    { ...citation, fileReference: { path: "/a.md" } as never },
    { ...citation, sourceId: null },
    { ...citation, chunkId: "c".repeat(129) },
  ]) {
    await act(async () => controller.handleCitationClick(other));
    await send();
  }
  expect(requests).toHaveLength(4);
  for (const request of requests)
    expect(request).not.toHaveProperty("onScreen");
});

test("a queued message keeps the preview open when it was sent", async () => {
  holdRuns = true;
  await mountPage();
  await openArtifact("artifact-1");
  let first: Promise<void> | undefined;
  await act(async () => {
    first = controller.handleSendMessage({ content: "first" });
  });
  await send("queued with a preview");
  await act(async () => controller.setPreviewArtifact(null));
  await send("queued with none");
  await openArtifact("artifact-2");
  expect(requests).toHaveLength(1);

  for (const count of [2, 3]) {
    await act(async () => finishRuns.shift()?.());
    await act(async () => first);
    await vi.waitFor(async () => {
      await flush();
      expect(requests).toHaveLength(count);
    });
  }
  await act(async () => finishRuns.shift()?.());

  expect(requests.map(({ content, onScreen }) => [content, onScreen])).toEqual([
    ["first", { viewing: { kind: "artifact", id: "artifact-1" } }],
    [
      "queued with a preview",
      { viewing: { kind: "artifact", id: "artifact-1" } },
    ],
    ["queued with none", undefined],
  ]);
});

test("a queued message that meets a busy chat again keeps its preview", async () => {
  holdRuns = true;
  await mountPage();
  await openArtifact("artifact-1");
  await act(async () => {
    void controller.handleSendMessage({ content: "first" });
  });
  await send("queued");
  await openArtifact("artifact-2");

  const streaming = globalThis.fetch;
  let refused = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (refused++ > 0) return streaming(url, init);
    return new Response(
      JSON.stringify({
        error: { code: "THREAD_RUN_ALREADY_ACTIVE", message: "busy" },
      }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  });
  await act(async () => finishRuns.shift()?.());
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(requests).toHaveLength(2);
    },
    { timeout: 3_000 },
  );
  await act(async () => finishRuns.shift()?.());
  expect(requests[1]).toMatchObject({
    content: "queued",
    onScreen: { viewing: { kind: "artifact", id: "artifact-1" } },
  });
});

test("an edit carries both parts, a refresh the side panel, a resume neither", async () => {
  setAncestors(["chrome-extension://abcdefghijklmnopabcdefghijklmnop"]);
  setPageReadKinds(["text"]);
  await mountPage();
  await openArtifact("artifact-1");
  const viewing = { kind: "artifact", id: "artifact-1" };
  const sidePanel = { version: 1, canRead: ["text"] };

  await act(async () =>
    controller.handleRestartFromMessage({
      groupId: "group-1",
      messageId: "message-1",
      message: "old",
      assistantMessageId: "answer-1",
      branchIndex: 0,
    }),
  );
  await send();
  await act(async () =>
    controller.handleRefreshLatest({
      groupId: "group-1",
      assistantMessageId: "answer-1",
      branchIndex: 0,
    }),
  );
  await act(async () =>
    controller.handleResumeToolConfirmation({
      approvalThreadRunId: "run-1",
      assistantMessageId: "answer-1",
      resolvedConfirmationIds: ["confirmation-1"],
      toolApprovalResume: { decisions: [{ type: "approve" }] },
    }),
  );

  expect(requests.map(({ mode, onScreen }) => [mode, onScreen])).toEqual([
    ["edit", { viewing, sidePanel }],
    ["refresh", { sidePanel }],
    ["resume", undefined],
  ]);
});

test("a message pins the page when send is pressed, a queued one too", async () => {
  setAncestors(["chrome-extension://abcdefghijklmnopabcdefghijklmnop"]);
  setPageReadKinds(["text"]);
  const pins: string[] = [];
  setPageReadHost({ pin: (pinId) => pins.push(pinId), read: () => {} });
  holdRuns = true;
  await mountPage();
  let first: Promise<void> | undefined;
  await act(async () => {
    first = controller.handleSendMessage({ content: "first" });
  });
  await send("queued");
  // Both pinned on pressing, before the queued one goes out.
  expect(pins).toHaveLength(2);
  expect(requests).toHaveLength(1);

  await act(async () => finishRuns.shift()?.());
  await act(async () => first);
  await vi.waitFor(async () => {
    await flush();
    expect(requests).toHaveLength(2);
  });
  await act(async () => finishRuns.shift()?.());

  const keys = requests.map(({ idempotencyKey }) => String(idempotencyKey));
  expect(keys.map((key) => pinForRun(key))).toEqual(pins);
  expect([...runsSentHere()]).toEqual(keys);
});

test("a resume the server refuses reports back to whoever asked for it", async () => {
  await mountPage();
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        // The API's error body: { code, message } at the top level.
        JSON.stringify({ code: "USER_QUESTION_ENDED", message: "ended" }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
  );
  const onFailed = vi.fn();
  await act(async () =>
    controller.handleResumeToolConfirmation({
      approvalThreadRunId: "run-1",
      assistantMessageId: "answer-1",
      resolvedConfirmationIds: ["page:int-1:call-1"],
      toolApprovalResume: {
        decisions: [],
        currentPage: { status: "declined", interruptId: "int-1" },
      },
      onFailed,
    }),
  );
  expect(onFailed).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: "USER_QUESTION_ENDED" }),
  );
});
