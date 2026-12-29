"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import type {
  ListCapabilityCatalogResponse,
  McpToolSelection,
  SourceConnector,
} from "@sourceweft/sdk";
import type {
  ChatSkillItem,
  ChatToolName,
  CitationRecord,
} from "./chat-canvas";
import type { ArtifactListItem, ThreadCitationRecord } from "./sources-hub";
import type { SourceItem } from "./source-types";

import { useDashboardChatState } from "../../_components/dashboard-chat-state";
import { useWorkspaceLayout } from "../../_components/dashboard-workspace-layout";
import { isEmbedMode } from "../../../../lib/thread-embed-params";

export type ChatHubMode = "new" | "thread";

/**
 * A sub-agent conversation opened beside its parent thread. The panel frames
 * the child's own route in embed mode, so the parent page never has to host a
 * second thread controller.
 */
export type ChatHubSubagentPanel = {
  /** The child thread shown in the panel. */
  threadId: string;
  /** Fallback title until the sidebar knows the child. */
  title: string;
  /** Every sub-agent conversation under the parent, for the switcher. */
  siblings: { id: string; title: string }[];
  onSelect: (threadId: string) => void;
  onClose: () => void;
  onOpenInNewWindow: (threadId: string) => void;
};

export type ChatHubRegistration = {
  mode: ChatHubMode;
  draftWorkContext?: import("./draft-files-panel").DraftWorkContext;
  onWorkFolderChange?: (folderId: string) => void;
  onChooseWorkFolder?: () => Promise<void>;
  workspaceId: string | null;
  workspaceName: string | null;
  threadId: string | null;
  threadTitle?: string;
  activeCitationIndex: number | null;
  activeCitationMessageId: string | null;
  displayedCitations: CitationRecord[];
  threadCitations: ThreadCitationRecord[];
  artifactsRefreshKey: number;
  workfilesRefreshKey: number;
  initialSources: SourceItem[];
  initialSourcesLoaded: boolean;
  activeSourceIds: string[];
  activeSkillIds: string[];
  activeMcpInstallIds: string[];
  activeMcpToolIds: string[];
  availableSkills: ChatSkillItem[];
  hubSkills: ChatSkillItem[];
  capabilityCatalog: ListCapabilityCatalogResponse | null;
  disabledToolNames: ChatToolName[];
  onSelectionChange: (sourceIds: string[]) => void;
  onSkillSelectionChange: (skillIds: string[]) => void;
  onMcpSelectionChange: (selection: McpToolSelection) => void;
  onConnectorsChange?: (connectors: SourceConnector[]) => void;
  onSkillsCatalogChange: () => Promise<void>;
  onCitationOpen?: (
    citation: CitationRecord,
    context?: { messageId?: string },
  ) => void;
  onCitationLocate?: (messageId: string) => void;
  onArtifactOpen: (artifact: ArtifactListItem) => void;
  previewArtifact: ArtifactListItem | null;
  onArtifactPreviewClose: () => void;
  onSourceLoad: (sources: SourceItem[]) => void;
  onSourceMerge: (sources: SourceItem[]) => void;
  /**
   * Takes the right-hand slot over sources and artifact previews when set.
   * Optional: only a thread page ever opens one.
   */
  subagentPanel?: ChatHubSubagentPanel | null;
};

import { useDesktopHubHost } from "./use-desktop-hub-host";

type ChatHubContextValue = {
  desktop: ReturnType<typeof useDesktopHubHost>;
  clearRegistration: (registration: ChatHubRegistration) => void;
  registration: ChatHubRegistration;
  mobileHubOpen: boolean;
  setMobileHubOpen: (open: boolean) => void;
  /** Shows the Hub, wherever it lives, with its add-source dialog open. */
  openAddSource: () => void;
  /** Set until a Hub on screen has opened the dialog. */
  addSourceRequested: boolean;
  clearAddSourceRequest: () => void;
  setRegistration: (partial: Partial<ChatHubRegistration>) => void;
};

const NOOP_ON_SELECTION_CHANGE: ChatHubRegistration["onSelectionChange"] =
  () => {};
const NOOP_ON_SKILL_SELECTION_CHANGE: ChatHubRegistration["onSkillSelectionChange"] =
  () => {};
const NOOP_ON_MCP_SELECTION_CHANGE: ChatHubRegistration["onMcpSelectionChange"] =
  () => {};
const NOOP_ON_SKILLS_CATALOG_CHANGE: ChatHubRegistration["onSkillsCatalogChange"] =
  async () => {};
const NOOP_ON_ARTIFACT_OPEN: ChatHubRegistration["onArtifactOpen"] = () => {};
const NOOP_ON_ARTIFACT_PREVIEW_CLOSE: ChatHubRegistration["onArtifactPreviewClose"] =
  () => {};
const NOOP_ON_SOURCE_LOAD: ChatHubRegistration["onSourceLoad"] = () => {};
const NOOP_ON_SOURCE_MERGE: ChatHubRegistration["onSourceMerge"] = () => {};
const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

function buildDefaultRegistration(): ChatHubRegistration {
  return {
    mode: "new",
    workspaceId: null,
    workspaceName: null,
    threadId: null,
    activeCitationIndex: null,
    activeCitationMessageId: null,
    displayedCitations: [],
    threadCitations: [],
    artifactsRefreshKey: 0,
    workfilesRefreshKey: 0,
    initialSources: [],
    initialSourcesLoaded: false,
    activeSourceIds: [],
    activeSkillIds: [],
    activeMcpInstallIds: [],
    activeMcpToolIds: [],
    availableSkills: [],
    hubSkills: [],
    capabilityCatalog: null,
    disabledToolNames: [],
    onSelectionChange: NOOP_ON_SELECTION_CHANGE,
    onSkillSelectionChange: NOOP_ON_SKILL_SELECTION_CHANGE,
    onMcpSelectionChange: NOOP_ON_MCP_SELECTION_CHANGE,
    onSkillsCatalogChange: NOOP_ON_SKILLS_CATALOG_CHANGE,
    onArtifactOpen: NOOP_ON_ARTIFACT_OPEN,
    previewArtifact: null,
    onArtifactPreviewClose: NOOP_ON_ARTIFACT_PREVIEW_CLOSE,
    onSourceLoad: NOOP_ON_SOURCE_LOAD,
    onSourceMerge: NOOP_ON_SOURCE_MERGE,
    subagentPanel: null,
  };
}

const ChatHubContext = createContext<ChatHubContextValue | null>(null);

export function ChatHubProvider({
  initialValue,
  children,
}: {
  initialValue?: Partial<ChatHubRegistration>;
  children: ReactNode;
}) {
  const [registration, setRegistrationState] = useState<ChatHubRegistration>(
    () => ({
      ...buildDefaultRegistration(),
      ...initialValue,
    }),
  );
  const {
    hubDrawerOpen: mobileHubOpen,
    setHubDrawerOpen: setMobileHubOpen,
    canDockHub,
  } = useWorkspaceLayout();
  const { sourcesVisible, toggleSourcesVisible } = useDashboardChatState();
  const [registered, setRegistered] = useState(false);
  const activeRegistration = useRef<ChatHubRegistration | null>(null);
  const desktop = useDesktopHubHost(registration, registered, () => {
    setMobileHubOpen(!canDockHub);
  });
  useEffect(() => {
    if (desktop.mode === "detached") setMobileHubOpen(false);
  }, [desktop.mode, setMobileHubOpen]);

  const setRegistration = useCallback(
    (partial: Partial<ChatHubRegistration>) => {
      activeRegistration.current = partial as ChatHubRegistration;
      setRegistered(true);
      setRegistrationState({ ...buildDefaultRegistration(), ...partial });
    },
    [],
  );

  const clearRegistration = useCallback((value: ChatHubRegistration) => {
    if (activeRegistration.current === value) setRegistered(false);
  }, []);
  const [addSourceRequested, setAddSourceRequested] = useState(false);
  const clearAddSourceRequest = useCallback(
    () => setAddSourceRequested(false),
    [],
  );
  const openAddSource = () => {
    // The request does not reach a Hub in its own window; it only comes forward.
    if (desktop.mode === "detached") {
      void desktop.open();
      return;
    }
    if (!desktop.inlineVisible) desktop.showInline();
    if (registration.previewArtifact) {
      // The preview stands in the Hub's place, and a saved view restores it.
      desktop.saveView({ ...desktop.getView(), artifactId: undefined });
      registration.onArtifactPreviewClose();
    }
    if (!canDockHub) setMobileHubOpen(true);
    else if (!sourcesVisible) toggleSourcesVisible();
    setAddSourceRequested(true);
  };
  const value = {
    addSourceRequested,
    clearAddSourceRequest,
    openAddSource,
    mobileHubOpen,
    registration,
    setMobileHubOpen,
    setRegistration,
    clearRegistration,
    desktop,
  };

  return (
    <ChatHubContext.Provider value={value}>{children}</ChatHubContext.Provider>
  );
}

export function useChatHubContext() {
  return useContext(ChatHubContext);
}

/**
 * Whether the slot beside the conversation is on screen. A sub-agent panel
 * takes it even while the Hub is hidden; otherwise it follows the Hub toggle
 * and the desktop Hub host.
 */
export function isHubSlotVisible(input: {
  canDockHub: boolean;
  desktop:
    Pick<ChatHubContextValue["desktop"], "mode" | "inlineVisible"> | undefined;
  sourcesVisible: boolean;
  subagentPanelOpen: boolean;
}) {
  return (
    input.canDockHub &&
    input.desktop?.mode !== "detached" &&
    input.desktop?.inlineVisible !== false &&
    (input.sourcesVisible || input.subagentPanelOpen)
  );
}

/**
 * Whether an open artifact preview is on screen: docked in the slot beside the
 * conversation, or in a sheet over it where the preview cannot dock.
 */
export function useArtifactPreviewVisible(subagentPanelOpen: boolean) {
  const desktop = useChatHubContext()?.desktop;
  const { sourcesVisible } = useDashboardChatState();
  const { canDockHub, canDockPreview } = useWorkspaceLayout();
  const embed = isEmbedMode(useSearchParams());
  const inSheet = sourcesVisible && !canDockPreview;
  const docked =
    !embed &&
    !subagentPanelOpen &&
    isHubSlotVisible({
      canDockHub,
      desktop,
      sourcesVisible,
      subagentPanelOpen,
    });
  return inSheet || docked;
}

export function useRegisterChatHub(registration: ChatHubRegistration) {
  const context = useChatHubContext();
  const setRegistration = context?.setRegistration;

  useBrowserLayoutEffect(() => {
    if (!setRegistration) return;
    setRegistration(registration);
    return () => context?.clearRegistration(registration);
  }, [registration, setRegistration, context?.clearRegistration]);
}
