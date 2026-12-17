// @vitest-environment jsdom

import { act, createElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import type { ChatSendInput } from "./chat-canvas/types";
import { ChatHubProvider } from "./chat-hub-context";
import { DashboardChatPageClient } from "./dashboard-chat-page-client";
import {
  clearPendingThreadTurn,
  readPendingThreadTurn,
} from "./pending-thread-turn";

type CanvasProps = {
  onArtifactPreview: (artifact: never) => void;
  onSendMessage: (input: ChatSendInput) => Promise<void>;
};

const state = vi.hoisted(() => {
  const noop = () => {};
  return {
    noop,
    canvas: null as unknown,
    createThread: (): Promise<unknown> =>
      Promise.resolve({ thread: { id: "thread-1" } }),
    router: { push: noop, replace: noop, prefetch: noop },
    search: new URLSearchParams(),
    dashboard: {
      adoptChat: noop,
      bootstrapModelCatalog: null,
      consumeBootstrapModelCatalog: () => null,
      initialChatPreferences: {
        thinking: { mode: "auto", effort: "medium" },
        webAccess: false,
        composerOptions: {},
      },
      sourcesVisible: true,
      startNewChat: noop,
      toggleSourcesVisible: noop,
      hasWorkspaceHydrated: true,
      isWorkspaceHydrating: false,
      pendingWorkspaceId: null,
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
    desktop: { mode: "inline", inlineVisible: true, promoteDraft: noop },
    creation: {
      ready: true,
      key: "cloud",
      userId: "user-1",
      draftId: "draft-1",
      target: { kind: "cloud" },
      error: null,
    },
    sources: {
      activeMcpInstallIds: [],
      activeMcpToolIds: [],
      activeSkillIds: [],
      activeSourceIds: [],
      availableSkills: [],
      effectiveActiveSkillIds: [],
      selectedSources: [],
    },
  };
});
// Every dynamic part of this page is a stand-in; only the canvas can send.
vi.mock("next/dynamic", () => ({
  default: () => (props: object) => {
    if ("onSendMessage" in props) state.canvas = props;
    return null;
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => state.router,
  useSearchParams: () => state.search,
}));
vi.mock("../../_components/dashboard-chat-state", () => ({
  useDashboardChatState: () => state.dashboard,
}));
vi.mock("../../_components/dashboard-workspace-layout", () => ({
  useWorkspaceLayout: () => state.layout,
}));
vi.mock("./use-desktop-hub-host", () => ({
  useDesktopHubHost: () => state.desktop,
}));
vi.mock("./chat-header", () => ({ ChatHeader: () => null }));
vi.mock("./chat-work-context", () => ({
  useChatCreationContext: () => state.creation,
  WorkingFolderPicker: () => null,
}));
vi.mock("../[threadId]/_thread/use-thread-sources", () => ({
  useThreadSources: () => state.sources,
}));
vi.mock("../../../../lib/use-desktop-auth-deep-link", () => ({
  useDesktopAuthDeepLink: () => {},
}));
vi.mock("../../../../lib/local-execution", () => ({
  localRequest: async () => ({ id: "creation-1" }),
}));
vi.mock("../../../../lib/chat-drafts", () => ({
  clearChatDraft: async () => {},
  readChatDraft: async () => null,
}));
vi.mock("../../../../lib/sdk", () => ({
  connectorsClient: { list: async () => ({ items: [] }) },
  contentClient: {
    createThread: () => state.createThread(),
    listByokProviders: async () => [],
    listByokCredentials: async () => ({ items: [] }),
    listByokModels: async () => ({ items: [] }),
  },
}));
vi.mock("./model-catalog-loader", () => ({
  loadThreadModelSelectorCatalog: async () => ({ kinds: {}, defaults: {} }),
}));
vi.mock("./model-catalog-utils", async (importOriginal) => {
  const llm = { id: "m", capabilities: {} };
  const selected = { llm, image: null, vision: null };
  return {
    ...(await importOriginal<object>()),
    mapCatalogKindsToModelItems: () => ({ llm: [llm], image: [], vision: [] }),
    resolveSelectedModels: () => selected,
    resolveSelectedModelsWithByok: () => selected,
  };
});

const canvas = () => state.canvas as CanvasProps;

beforeEach(() => {
  clearPendingThreadTurn("thread-1");
  sessionStorage.clear();
  state.dashboard.sourcesVisible = true;
  state.createThread = async () => ({ thread: { id: "thread-1" } });
});
afterEach(unmountAll);

async function mountWithOpenArtifact() {
  await mountWithIntl(
    createElement(
      ChatHubProvider,
      null,
      createElement(DashboardChatPageClient),
    ),
  );
  await act(async () =>
    canvas().onArtifactPreview({ id: "artifact-1" } as never),
  );
}

test("the first message of a new chat carries it", async () => {
  let created: (result: unknown) => void = () => {};
  state.createThread = () =>
    new Promise((resolve) => {
      created = resolve;
    });
  await mountWithOpenArtifact();
  let sent: Promise<void> | undefined;
  await act(async () => {
    sent = canvas().onSendMessage({ content: "What is this?" });
  });
  // Opened while the conversation is being created: too late to be "this".
  await act(async () =>
    canvas().onArtifactPreview({ id: "artifact-2" } as never),
  );
  await act(async () => {
    created({ thread: { id: "thread-1" } });
    await sent;
  });
  expect(readPendingThreadTurn("thread-1")).toMatchObject({
    content: "What is this?",
    onScreen: { viewing: { kind: "artifact", id: "artifact-1" } },
  });
});

test("the first message carries nothing while the preview is hidden", async () => {
  state.dashboard.sourcesVisible = false;
  await mountWithOpenArtifact();
  await act(async () => canvas().onSendMessage({ content: "Hello" }));
  const turn = readPendingThreadTurn("thread-1");
  expect(turn?.content).toBe("Hello");
  expect(turn?.onScreen).toBeUndefined();
});
