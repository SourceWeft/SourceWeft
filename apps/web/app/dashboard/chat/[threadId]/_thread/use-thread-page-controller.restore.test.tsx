// @vitest-environment jsdom

// The composer has already cleared when handleSendMessage runs, so every early
// return has to hand the message back. Everything around the send gate is
// stubbed.
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { afterEach, beforeEach, test, vi } from "vitest";
import { flush, mountWithIntl, unmountAll } from "@/test/react";
import { useThreadPageController } from "./use-thread-page-controller";

const state = vi.hoisted(() => ({
  local: { ready: true, message: null as string | null },
  hub: vi.fn(async () => {}),
  modelCatalogStatus: "ready",
  llm: { capabilities: {} } as { capabilities?: object },
  sourceSelectionReady: true,
  streamThreadAction: vi.fn(async () => {}),
  noop: () => {},
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../../lib/hub-send-barrier", () => ({
  synchronizeHubBeforeSend: () => state.hub(),
}));
vi.mock("../../../../../lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: null, isPending: false }) },
}));
vi.mock("../../../../../lib/sdk", () => ({
  contentClient: {},
  connectorsClient: { list: async () => ({ items: [] }) },
}));
vi.mock("../../../../../lib/use-desktop-auth-deep-link", () => ({
  useDesktopAuthDeepLink: () => {},
}));
vi.mock("../../../_components/dashboard-shortcuts", () => ({
  DASHBOARD_WORKSPACE_SHORTCUT_LIMIT: 0,
  getDashboardWorkspaceShortcutKeys: () => [],
  useDashboardShortcuts: () => {},
  useDashboardShortcutsOpenListener: () => {},
  useDashboardShortcutPlatform: () => "mac",
}));
vi.mock("../../../_components/dashboard-workspace-layout", () => ({
  useWorkspaceLayout: () => ({
    canDockHub: true,
    canDockPreview: true,
    ready: false,
    setHubDrawerOpen: () => {},
  }),
}));
vi.mock("../../_components/local-conversation-status", () => ({
  useLocalConversationStatus: () => state.local,
}));
vi.mock("./host-owned-thread", () => ({
  useUnlistedHostOwnedThread: () => ({ item: null, pending: false }),
}));
vi.mock("./use-thread-sources", () => {
  const sources = {
    activeMcpInstallIds: [],
    activeMcpToolIds: [],
    activeSkillIds: [],
    activeSourceIds: [],
    availableSkills: [],
    effectiveActiveSkillIds: [],
    librarySources: [],
    selectedSources: [],
    handleSkillSelectionChange: () => {},
    persistActiveSourceIds: () => {},
  };
  return {
    useThreadSources: () => ({
      ...sources,
      sourceSelectionReady: state.sourceSelectionReady,
      sourceSelectionRevision: 1,
    }),
  };
});
vi.mock("./use-thread-models", () => ({
  useThreadModels: () => ({
    modelCatalogStatus: state.modelCatalogStatus,
    selectedModels: { llm: state.llm },
    selectedByokModels: {},
    searchEnabled: false,
    thinkingSettings: {},
  }),
}));
vi.mock("../chat-stream-runner-control", () => ({
  resolveOtherUserRunActive: () => false,
  resolveWaitingForApprovalRun: () => null,
  useChatStreamRunnerControl: () => ({
    activeThreadRun: null,
    activeThreadRunRef: { current: null },
    attachedRunKeyRef: { current: null },
    isStreamingRef: { current: false },
    chatExecutionState: "idle",
    isStreaming: false,
    isStopping: false,
    clearTerminalLocalRunState: state.noop,
    setActiveThreadRun: state.noop,
  }),
}));
vi.mock("./use-thread-messages", () => {
  const messages: never[] = [];
  const merge = (value: unknown) => value;
  return {
    useThreadMessages: () => ({
      messages,
      mergeStreamingAssistantIntoMessages: merge,
      loadThreadMessages: async () => {},
      loadThreadMessagesWithResult: async () => {},
      setMessages: state.noop,
      setStreamingAssistantSnapshot: state.noop,
    }),
  };
});
vi.mock("./use-thread-versioning", () => {
  const messageGroups: never[] = [];
  return {
    useThreadVersioning: () => ({
      messageGroups,
      displayedCitations: [],
      pendingLatestVersionSelectionRef: { current: null },
      resetVersioningState: state.noop,
      setActiveVersionByGroup: state.noop,
    }),
  };
});
vi.mock("./use-thread-previews", () => ({ useThreadPreviews: () => ({}) }));
vi.mock("./use-thread-presence", () => ({ useThreadPresence: () => ({}) }));
vi.mock("./use-thread-room", () => ({ useThreadRoom: () => {} }));
vi.mock("./use-attach-reattach", () => ({ useAttachReattach: () => ({}) }));
vi.mock("./use-thread-bootstrap", () => ({
  useThreadBootstrap: () => ({ recovery: null }),
}));
vi.mock("./use-thread-stream-action", () => ({
  useThreadStreamAction: () => ({
    streamThreadAction: state.streamThreadAction,
  }),
}));

const dashboardState = {
  workspaceId: "workspace-1",
  hasWorkspaceHydrated: true,
  isWorkspaceHydrating: false,
  privateChats: [],
  sharedChats: [],
  archivedChats: [],
  workspaces: [],
  memoryOverrides: {},
};
let controller: ReturnType<typeof useThreadPageController>;

function Harness() {
  controller = useThreadPageController({
    dashboardState: dashboardState as never,
    router: {} as never,
    threadId: "thread-1",
  });
  return null;
}

const images = [
  { dataUrl: "data:image/png;base64,aGk=", mimeType: "image/png" as const },
];

async function send() {
  await mountWithIntl(createElement(Harness));
  await act(async () =>
    controller.handleSendMessage({ content: "keep me", images }),
  );
  await flush();
}

beforeEach(() => {
  state.local = { ready: true, message: null };
  state.hub = vi.fn(async () => {});
  state.modelCatalogStatus = "ready";
  state.llm = { capabilities: {} };
  state.sourceSelectionReady = true;
  state.streamThreadAction.mockClear();
});
afterEach(unmountAll);

const blockers: Array<[string, () => void]> = [
  ["the local computer", () => (state.local = { ready: false, message: null })],
  [
    "hub sync",
    () =>
      (state.hub = vi.fn(async () => {
        throw new Error("hub updating");
      })),
  ],
  ["the model catalog", () => (state.modelCatalogStatus = "loading")],
  ["model capabilities", () => (state.llm = {})],
  ["the sources", () => (state.sourceSelectionReady = false)],
];

for (const [name, block] of blockers) {
  test(`a send refused by ${name} hands the message back`, async () => {
    block();

    await send();

    assert.equal(state.streamThreadAction.mock.calls.length, 0);
    assert.deepEqual(
      controller.composerRestores?.map(({ content, images }) => ({
        content,
        images,
      })),
      [{ content: "keep me", images }],
    );
    const [restore] = controller.composerRestores;
    await act(async () => controller.onComposerRestored(restore!.id));
    assert.deepEqual(controller.composerRestores, []);
  });
}

test("an accepted send restores nothing", async () => {
  await send();

  assert.equal(state.streamThreadAction.mock.calls.length, 1);
  assert.deepEqual(controller.composerRestores, []);
});
