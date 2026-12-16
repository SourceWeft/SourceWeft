"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  SquareCheckBig,
  SquareMinus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import {
  type ListCapabilityCatalogResponse,
  type McpToolSelection,
  type SourceConnector,
} from "@sourceweft/sdk";
import {
  Alert,
  AlertDescription,
} from "@sourceweft/ui-web/components/ui/alert";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { contentClient } from "../../../../../lib/sdk";
import { McpIcon, SkillIcon } from "../../../../_components/site-icons";
import { SkillsGallery } from "../../../skills/_components/skills-gallery";
import type { CitationRecord } from "../chat-canvas";
import { SourcePreviewPanel } from "../source-preview-panel";
import {
  expandSelectedSources,
  minimalSourceItem,
  type SourceItem,
} from "../source-types";
import { artifactMatchesQuery } from "./artifacts";
import { ManageConnectorsDialog } from "./connectors/manage-dialog";
import { ConnectorSettingsDialog } from "./connectors/settings-dialog";
import { ConnectorsTab } from "./connectors/tab";
import { ConnectorDisconnectDialog } from "./connectors/disconnect-dialog";
import { RotateCredentialDialog } from "./connectors/rotate-credential-dialog";
import { AddLoginFlowDialog } from "./connectors/add-login-flow-dialog";
import {
  useConnectors,
  type TrackConnectorSyncRun,
} from "./connectors/use-connectors";
import { createHubTabStorage } from "./storage";
import { CitationsTab } from "./citations/tab";
import { SkillReadmeDialog } from "./skills/readme-dialog";
import {
  useCitations,
  type CitationOpenContext,
  type ThreadCitationRecord,
} from "./citations/use-citations";
import { SkillsTab } from "./skills/tab";
import {
  buildHubSkillIconsById,
  countFilteredSkills,
  type HubSkillItem,
} from "./skills/use-skills";
import { ArtifactsTab } from "./artifacts/tab";
import { loadArtifactDetail } from "./artifacts/artifact-detail-loader";
import { useArtifacts } from "./artifacts/use-artifacts";
import { McpTab } from "./mcp/tab";
import { useMcp } from "./mcp/use-mcp";
import { McpMarket } from "../../../mcp/_components/mcp-market";
import { sourceMatchesQuery } from "./sources/components";
import {
  AddSourceDialog,
  CreateDirectoryDialog,
  DeleteSelectedSourcesDialog,
  DeleteSourceDialog,
  MoveSourceDialog,
  ReadmeDialog,
} from "./sources/dialogs";
import { SourcesTab } from "./sources/tab";
import { useAddSourceDialogState } from "./sources/use-add-source-dialog";
import {
  SourceDiscoveryDialog,
  useSourceDiscoveryAvailable,
} from "./discovery/source-discovery-dialog";
import { ResearchDialog } from "./research/research-dialog";
import { YouTubeListingDialog } from "./youtube/youtube-listing-dialog";
import { ResearchEntry } from "./research/research-entry";
import { useSources } from "./sources/use-sources";
import {
  DeleteWorkfileDialog,
  WorkfilePreviewDialog,
} from "./workfiles/dialogs";
import { DraftFilesPanel, type DraftWorkContext } from "../draft-files-panel";
import { LocalFilesPanel } from "../local-files-panel";
import { useLocalConversationStatus } from "../local-conversation-status";
import { WorkfilesTab } from "./workfiles/tab";
import { UploadFilesButton } from "./workfiles/upload-button";
import { useWorkfiles, workfileMatchesQuery } from "./workfiles/use-workfiles";
import type { ArtifactListItem, ArtifactSummaryItem } from "./types";
import { useConnectorSyncRuns } from "./use-connector-sync-runs";
import { getErrorMessage } from "./lib/errors";
import { GenerateMenu } from "./generate/generate-menu";

export { ArtifactPreviewPanel } from "../artifact-preview/artifact-preview-panel";
export type { ArtifactListItem, ArtifactSummaryItem } from "./types";
export type { ThreadCitationRecord } from "./citations/use-citations";
export type { HubSkillItem } from "./skills/use-skills";

const tabs = [
  "Sources",
  "Files",
  "Artifacts",
  "Connectors",
  "Skills",
  "MCP",
] as const;
const HUB_ACTIVE_TAB_STORAGE_KEY = "chat:sources-hub:active-tab:v1";
const ACTIVE_SYNC_RUN_TABS = new Set<HubTab>(["Sources", "Connectors"]);

type HubTab = (typeof tabs)[number] | "Citations";
const hubTabStorage = createHubTabStorage<HubTab>({
  allowedTabs: [...tabs, "Citations"],
  defaultTab: "Sources",
  storageKey: HUB_ACTIVE_TAB_STORAGE_KEY,
});

const persistHubTab = hubTabStorage.persistHubTab;
const getLastHubActiveTab = hubTabStorage.getLastHubActiveTab;

function shouldPollConnectorSyncRuns(tab: HubTab) {
  return ACTIVE_SYNC_RUN_TABS.has(tab);
}

function countFilteredSources(items: SourceItem[], searchQuery: string) {
  const q = searchQuery.trim().toLowerCase();
  if (!q) {
    return items.length;
  }
  return items.filter((source) => sourceMatchesQuery(source, q)).length;
}

export function SourcesHub({
  onPopOut,
  windowBusy = false,
  onActivityChange,
  initialView,
  onViewChange,
  viewKey,
  addSourceRequested = false,
  onAddSourceRequestHandled,
  activeCitationIndex = null,
  citations = [],
  currentCitationMessageId = null,
  mode,
  draftWorkContext,
  onWorkFolderChange,
  onChooseWorkFolder,
  onCitationOpen,
  onCitationLocate,
  selectedIds,
  onSelectionChange,
  onAutomaticSelectionChange,
  threadCitations = [],
  threadId = null,
  artifactsRefreshKey = 0,
  workfilesRefreshKey = 0,
  workspaceId,
  workspaceName,
  initialSources = [],
  initialSourcesLoaded = false,
  onSourceLoad,
  onSourceMerge,
  onConnectorsChange,
  onArtifactOpen,
  onSkillsCatalogChange,
  installedSkills = [],
  hubSkills,
  capabilityCatalog,
  selectedSkillIds = [],
  onSkillSelectionChange = () => {},
  selectedMcpInstallIds = [],
  selectedMcpToolIds = [],
  onMcpSelectionChange = () => {},
  disabledToolNames = [],
  onClose,
  variant = "panel",
}: {
  onPopOut?: () => void;
  windowBusy?: boolean;
  onActivityChange?: (activity: { editing: boolean; busy: boolean }) => void;
  initialView?: import("../hub-protocol").HubViewState;
  onViewChange?: (view: import("../hub-protocol").HubViewState) => void;
  viewKey?: string;
  /** Opens the add-source dialog, then reports it handled. */
  addSourceRequested?: boolean;
  onAddSourceRequestHandled?: () => void;
  activeCitationIndex?: number | null;
  citations?: CitationRecord[];
  currentCitationMessageId?: string | null;
  mode: "thread" | "new";
  draftWorkContext?: DraftWorkContext;
  onWorkFolderChange?: (folderId: string) => void;
  onChooseWorkFolder?: () => Promise<void>;
  onCitationOpen?: (
    citation: CitationRecord,
    context?: CitationOpenContext,
  ) => void;
  onCitationLocate?: (messageId: string) => void;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onAutomaticSelectionChange?: (ids: string[]) => void;
  threadCitations?: ThreadCitationRecord[];
  threadId?: string | null;
  artifactsRefreshKey?: number;
  workfilesRefreshKey?: number;
  workspaceId?: string | null;
  workspaceName?: string | null;
  initialSources?: SourceItem[];
  initialSourcesLoaded?: boolean;
  onSourceLoad?: (sources: SourceItem[]) => void;
  onSourceMerge?: (sources: SourceItem[]) => void;
  onConnectorsChange?: (connectors: SourceConnector[]) => void;
  onArtifactOpen?: (artifact: ArtifactListItem) => void;
  onSkillsCatalogChange?: () => void | Promise<void>;
  installedSkills?: HubSkillItem[];
  hubSkills?: HubSkillItem[];
  capabilityCatalog?: ListCapabilityCatalogResponse | null;
  selectedSkillIds?: string[];
  onSkillSelectionChange?: (ids: string[]) => void;
  selectedMcpInstallIds?: string[];
  selectedMcpToolIds?: string[];
  onMcpSelectionChange?: (selection: McpToolSelection) => void;
  disabledToolNames?: string[];
  onClose?: () => void;
  variant?: "panel" | "drawer" | "window";
}) {
  const t = useTranslations("dashboardSourcesHub");
  const [activeTab, setActiveTab] = useState<HubTab>(
    () =>
      (initialView?.tab && [...tabs, "Citations"].includes(initialView.tab)
        ? initialView.tab
        : getLastHubActiveTab()) as HubTab,
  );
  const localStatus = useLocalConversationStatus(
    workspaceId,
    mode === "thread" ? threadId : null,
  );
  const executionError =
    mode === "thread" &&
    (localStatus.status === "unavailable" || localStatus.status === "error") &&
    localStatus.info?.executionTarget.kind !== "cloud"
      ? localStatus.message
      : null;
  const execution = localStatus.info
    ? {
        threadId,
        kind: localStatus.info.executionTarget.kind,
        computerName: localStatus.info.target?.name,
      }
    : null;
  const cloudWorkfiles =
    mode === "thread" &&
    execution?.threadId === threadId &&
    execution.kind === "cloud";
  const [searchQueries, setSearchQueries] = useState<Record<HubTab, string>>({
    Sources: "",
    Files: "",
    Artifacts: "",
    Skills: "",
    MCP: "",
    Citations: "",
    Connectors: "",
    ...initialView?.queries,
  });
  const searchQuery = searchQueries[activeTab];
  const viewRef = useRef(onViewChange);
  viewRef.current = onViewChange;
  const scrollPositions = useRef(initialView?.scroll ?? {});
  const hubRoot = useRef<HTMLElement | null>(null);
  const lastViewKey = useRef(viewKey);
  const initialPreview = useRef(initialView);
  const restoredSource = useRef(false);
  const restoredWorkfile = useRef(false);
  const deferredSearchQueries = useDeferredValue(searchQueries);
  const deferredSearchQuery = deferredSearchQueries[activeTab];
  const skillsForHub = hubSkills ?? installedSkills;
  const currentWorkspaceIdRef = useRef<string | null | undefined>(workspaceId);
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  const [tabScrollState, setTabScrollState] = useState({
    canScrollLeft: false,
    canScrollRight: false,
  });
  const [previewSkillCatalogId, setPreviewSkillCatalogId] = useState<
    string | null
  >(null);
  const [isSkillsGalleryOpen, setIsSkillsGalleryOpen] = useState(false);
  const [isMcpMarketOpen, setIsMcpMarketOpen] = useState(false);
  const [openingArtifactId, setOpeningArtifactId] = useState<string | null>(
    null,
  );
  const artifactOpenGenerationRef = useRef(0);
  const {
    workfiles,
    isLoadingWorkfiles,
    workfilesLoadingError,
    previewWorkfile,
    setPreviewWorkfile,
    deleteWorkfile,
    setDeleteWorkfile,
    workfileBusyByPath,
    refreshWorkfiles,
    handleOpenWorkfile,
    handleConfirmDeleteWorkfile,
  } = useWorkfiles({
    mode,
    enabled: cloudWorkfiles,
    workspaceId,
    threadId,
    workfilesRefreshKey,
    currentWorkspaceIdRef,
  });
  const {
    artifacts,
    isLoadingArtifacts,
    isLoadingMoreArtifacts,
    artifactsLoadingError,
    artifactsNextCursor,
    refreshArtifacts,
    loadMoreArtifacts,
  } = useArtifacts({
    workspaceId,
    artifactsRefreshKey,
    currentWorkspaceIdRef,
    enabled: activeTab === "Artifacts",
  });
  const { mcpInstalls, isLoadingMcp, mcpLoadingError, refreshMcpInstalls } =
    useMcp({
      workspaceId,
      selectedMcpInstallIds,
      selectedMcpToolIds,
      onMcpSelectionChange,
      currentWorkspaceIdRef,
    });
  const trackConnectorSyncRunRef = useRef<TrackConnectorSyncRun | null>(null);
  const stableTrackConnectorSyncRun = useCallback<TrackConnectorSyncRun>(
    (run) => trackConnectorSyncRunRef.current?.(run),
    [],
  );
  const refreshSourcesRef = useRef<() => void | Promise<void>>(() => {});
  const refreshSourcesForConnectors = useCallback(
    () => refreshSourcesRef.current(),
    [],
  );
  const manualConnectorSyncSourcesRef = useRef<
    Map<string, { knownSourceIds: Set<string> }>
  >(new Map());
  const addSourceDialog = useAddSourceDialogState();
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [youTubeListing, setYouTubeListing] = useState<{
    url: string;
    parentSourceId: string | null;
  } | null>(null);
  const discoveryAvailable = useSourceDiscoveryAvailable(workspaceId);
  const [researchOpen, setResearchOpen] = useState(false);
  const {
    sources,
    refreshSources,
    mergeIncrementalSources,
    replaceConnectorSources,
    sourceTreeIndex,
    selectableSourceIds,
    allSelectableSourcesSelected,
    selectedSourceIdsForBulkDelete,
    selectedSourceCoverageCount,
    isLoading,
    loadingError,
    pendingSourceIds,
    expandedDirectoryIds,
    userCollapsedDirectoryIds,
    editingSourceId,
    editingTitle,
    setEditingTitle,
    rowBusyById,
    previewSource,
    setPreviewSource,
    deleteSource,
    setDeleteSource,
    deleteSelectedSourcesOpen,
    setDeleteSelectedSourcesOpen,
    isDeletingSelectedSources,
    isCreateDirectoryOpen,
    setIsCreateDirectoryOpen,
    directoryTitle,
    setDirectoryTitle,
    directoryContext,
    setDirectoryContext,
    directoryParentSourceId,
    setDirectoryParentSourceId,
    readmeSource,
    setReadmeSource,
    readmeContent,
    setReadmeContent,
    moveSource,
    setMoveSource,
    moveParentSourceId,
    setMoveParentSourceId,
    isSubmitting,
    handleToggle,
    handleToggleAllSources,
    handleStartRename,
    handleCancelRename,
    handleSubmitRename,
    handleRequestDeleteSource,
    handleConfirmDeleteSource,
    handleConfirmDeleteSelectedSources,
    handleRetrySource,
    handleReindexSource,
    handlePreviewSource,
    handleOpenReadmeDialog,
    handleOpenCreateDirectory,
    handleCreateDirectory,
    handleUpdateReadme,
    handleOpenMoveDialog,
    handleMoveSource,
    handleDownloadSource,
    handleCreateTextSource,
    handleCreateUrlSource,
    handleUploadFiles,
    handleDirectoryExpandedChange,
  } = useSources({
    workspaceId,
    expansionScope: viewKey,
    currentWorkspaceIdRef,
    initialSources,
    initialSourcesLoaded,
    onSourceLoad,
    onSourceMerge,
    selectedIds,
    onSelectionChange,
    onAutomaticSelectionChange,
    manualConnectorSyncSourcesRef,
    addSourceDialog,
  });
  refreshSourcesRef.current = refreshSources;
  const {
    connectors,
    connectorAccounts,
    availableConnectorTypes,
    selectionSpecByType,
    connectorManifestInfoByType,
    isLoadingConnectors,
    connectorsLoadingError,
    connectorBusyById,
    connectorWaitingByType,
    isManageConnectorsOpen,
    setIsManageConnectorsOpen,
    manageConnectorsInitialTab,
    connectorReadinessById,
    pendingDisconnectConnector,
    setPendingDisconnectConnector,
    disconnectConnectorHardDelete,
    setDisconnectConnectorHardDelete,
    connectorWebhookEventsById,
    connectorWebhookConfigsById,
    setConnectorSettingsConnectorId,
    connectorSettingsActivity,
    isLoadingConnectorSettingsActivity,
    connectorSettingsActivityError,
    connectorSettingsConnector,
    refreshConnectors,
    openConnectorSettings,
    handleOpenConnectorSettingsById,
    openManageConnectors,
    handleConnectConnector,
    handleReconnectConnector,
    handleCreateConnector,
    handleCancelConnector,
    handleCopyWebhook,
    handleSyncConnector,
    handleCheckFeed,
    handleAddFeed,
    handleCheckForum,
    handleAddForum,
    handleCheckSite,
    handleAddSite,
    handleCheckGhost,
    handleAddGhost,
    handleCheckBookstack,
    handleAddBookstack,
    handleCheckDev,
    handleAddDev,
    handleCheckCredential,
    handleAddCredential,
    rotateCredentialConnector,
    setRotateCredentialConnector,
    handleRotateCredential,
    loginFlowState,
    setLoginFlowState,
    handleAddLoginFlow,
    handleStartLoginFlow,
    handlePollLoginFlow,
    handleCancelLoginFlow,
    handleLoginFlowConnected,
    handleToggleConnectorStatus,
    handleSaveConnectorSettings,
    handleConfirmDisconnectConnector,
  } = useConnectors({
    workspaceId,
    currentWorkspaceIdRef,
    onConnectorsChange,
    trackConnectorSyncRun: stableTrackConnectorSyncRun,
    refreshSources: refreshSourcesForConnectors,
    sources,
    manualConnectorSyncSourcesRef,
  });
  const {
    citationScope,
    setCitationScope,
    currentCitationItems,
    threadCitationItems,
    activeCitationItems,
    filteredCitationItems,
    activeCitationChunkId,
  } = useCitations({
    mode,
    citations,
    threadCitations,
    activeCitationIndex,
    searchQuery: deferredSearchQueries.Citations,
  });
  const researchExistingUrls = useMemo(
    () =>
      sources.flatMap((source) =>
        typeof source.externalUri === "string" ? [source.externalUri] : [],
      ),
    [sources],
  );
  const filteredSourceCount = useMemo(
    () => countFilteredSources(sources, deferredSearchQueries.Sources),
    [deferredSearchQueries.Sources, sources],
  );
  const filteredSkillCount = useMemo(
    () => countFilteredSkills(skillsForHub, deferredSearchQueries.Skills),
    [deferredSearchQueries.Skills, skillsForHub],
  );
  const skillIconsById = useMemo(
    () => buildHubSkillIconsById(skillsForHub, capabilityCatalog),
    [capabilityCatalog, skillsForHub],
  );
  const filteredWorkfileCount = useMemo(() => {
    const q = deferredSearchQueries.Files.trim().toLowerCase();
    return q
      ? workfiles.filter((file) => workfileMatchesQuery(file, q)).length
      : workfiles.length;
  }, [deferredSearchQueries.Files, workfiles]);
  const filteredArtifactCount = useMemo(() => {
    const q = deferredSearchQueries.Artifacts.trim().toLowerCase();
    return q
      ? artifacts.filter((artifact) => artifactMatchesQuery(artifact, q)).length
      : artifacts.length;
  }, [artifacts, deferredSearchQueries.Artifacts]);
  function setActiveSearchQuery(value: string) {
    setSearchQueries((current) => ({
      ...current,
      [activeTab]: value,
    }));
  }

  async function handleWorkspaceSkillEnabledChange(
    skill: HubSkillItem,
    enabled: boolean,
  ) {
    if (!workspaceId || !skill.workspaceSkillId) {
      return;
    }

    try {
      await contentClient.updateWorkspaceSkill(
        workspaceId,
        skill.workspaceSkillId,
        {
          enabled,
        },
      );
      if (!enabled && selectedSkillIds.includes(skill.id)) {
        onSkillSelectionChange(
          selectedSkillIds.filter((id) => id !== skill.id),
        );
      }
      await onSkillsCatalogChange?.();
    } catch (error) {
      toast.error(
        getErrorMessage(
          error,
          enabled ? t("skills.enableFailed") : t("skills.disableFailed"),
        ),
      );
    }
  }

  function handleActiveTabChange(tab: HubTab) {
    setActiveTab(tab);
    persistHubTab(tab);
  }

  const openAddSourceDialog = addSourceDialog.open;
  useEffect(() => {
    if (!addSourceRequested) return;
    setActiveTab("Sources");
    persistHubTab("Sources");
    openAddSourceDialog(null);
    onAddSourceRequestHandled?.();
  }, [addSourceRequested, onAddSourceRequestHandled, openAddSourceDialog]);

  const updateTabScrollState = useCallback(() => {
    const strip = tabStripRef.current;
    if (!strip) {
      return;
    }

    const maxScrollLeft = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const nextState = {
      canScrollLeft: strip.scrollLeft > 1,
      canScrollRight: strip.scrollLeft < maxScrollLeft - 1,
    };

    setTabScrollState((current) =>
      current.canScrollLeft === nextState.canScrollLeft &&
      current.canScrollRight === nextState.canScrollRight
        ? current
        : nextState,
    );
  }, []);

  const scrollTabStrip = useCallback((direction: "left" | "right") => {
    const strip = tabStripRef.current;
    if (!strip) {
      return;
    }
    const amount = Math.max(strip.clientWidth * 0.7, 120);
    strip.scrollBy({
      left: direction === "left" ? -amount : amount,
      behavior: "smooth",
    });
  }, []);

  useEffect(() => {
    if (lastViewKey.current === viewKey) return;
    lastViewKey.current = viewKey;
    if (initialView?.tab && [...tabs, "Citations"].includes(initialView.tab))
      setActiveTab(initialView.tab as HubTab);
    setSearchQueries({
      Sources: "",
      Files: "",
      Artifacts: "",
      Skills: "",
      MCP: "",
      Citations: "",
      Connectors: "",
      ...initialView?.queries,
    });
    scrollPositions.current = initialView?.scroll ?? {};
  }, [viewKey, initialView]);
  useEffect(() => {
    viewRef.current?.({
      tab: activeTab,
      queries: searchQueries,
      sourceId: previewSource?.id,
      workfilePath: previewWorkfile?.path,
      scroll: scrollPositions.current,
    });
  }, [activeTab, searchQueries, previewSource?.id, previewWorkfile?.path]);
  useEffect(() => {
    const root = hubRoot.current;
    if (!root) return;
    const scroller = root.querySelector<HTMLElement>(".overflow-y-auto");
    if (scroller) scroller.scrollTop = scrollPositions.current[activeTab] ?? 0;
  }, [activeTab, viewKey, isLoading, isLoadingArtifacts, isLoadingWorkfiles]);

  useEffect(() => {
    if (
      restoredSource.current ||
      !initialPreview.current?.sourceId ||
      isLoading
    )
      return;
    const source = sources.find(
      (item) => item.id === initialPreview.current?.sourceId,
    );
    if (source) {
      restoredSource.current = true;
      setPreviewSource(source);
    }
  }, [sources, isLoading, setPreviewSource]);
  useEffect(() => {
    if (
      !cloudWorkfiles ||
      restoredWorkfile.current ||
      !initialPreview.current?.workfilePath ||
      isLoadingWorkfiles
    )
      return;
    const file = workfiles.find(
      (item) => item.path === initialPreview.current?.workfilePath,
    );
    if (file) {
      restoredWorkfile.current = true;
      void handleOpenWorkfile(file);
    }
  }, [cloudWorkfiles, workfiles, isLoadingWorkfiles, handleOpenWorkfile]);

  useEffect(() => {
    updateTabScrollState();
  });

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip) {
      return;
    }

    updateTabScrollState();

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateTabScrollState);

    resizeObserver?.observe(strip);
    for (const child of Array.from(strip.children)) {
      resizeObserver?.observe(child);
    }

    window.addEventListener("resize", updateTabScrollState);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateTabScrollState);
    };
  }, [updateTabScrollState]);

  useEffect(() => {
    currentWorkspaceIdRef.current = workspaceId;
    artifactOpenGenerationRef.current += 1;
    setOpeningArtifactId(null);
  }, [workspaceId]);

  const { trackConnectorSyncRun } = useConnectorSyncRuns({
    workspaceId,
    isPollingTab: shouldPollConnectorSyncRuns(activeTab),
    mergeIncrementalSources,
    replaceConnectorSources,
    refreshConnectors,
  });
  trackConnectorSyncRunRef.current = trackConnectorSyncRun;

  const tabCounts: Partial<Record<HubTab, number>> = {
    Sources: selectedSourceCoverageCount,
    Files: cloudWorkfiles ? workfiles.length : undefined,
    Artifacts: artifacts.length,
    Skills: selectedSkillIds.length,
    MCP: selectedMcpInstallIds.length + selectedMcpToolIds.length,
    Citations: citations.length,
    Connectors: connectors.length,
  };

  const handlePreviewArtifact = useCallback(
    async (artifact: ArtifactSummaryItem) => {
      if (!workspaceId || !onArtifactOpen) {
        return;
      }
      const activeWorkspaceId = workspaceId;
      const generation = artifactOpenGenerationRef.current + 1;
      artifactOpenGenerationRef.current = generation;
      setOpeningArtifactId(artifact.id);
      try {
        const detail = await loadArtifactDetail({
          workspaceId: activeWorkspaceId,
          summary: artifact,
        });
        if (
          artifactOpenGenerationRef.current === generation &&
          currentWorkspaceIdRef.current === activeWorkspaceId
        ) {
          onArtifactOpen(detail);
        }
      } catch (error) {
        if (artifactOpenGenerationRef.current === generation) {
          toast.error(getErrorMessage(error, t("artifacts.couldNotLoad")));
        }
      } finally {
        if (artifactOpenGenerationRef.current === generation) {
          setOpeningArtifactId(null);
        }
      }
    },
    [onArtifactOpen, workspaceId, t],
  );

  // What "Generate" works from: the selection with folders expanded to the
  // documents inside them.
  const generateSources = useMemo(
    () =>
      expandSelectedSources(sources, selectedIds)
        .filter((source) => source.sourceType !== "directory")
        .map((source) => ({ id: source.id, title: source.title })),
    [selectedIds, sources],
  );

  // Opens what a Generate entry queued. The hub's artifact list re-reads
  // itself whenever its tab is shown, so the new artifact is listed there.
  const handleGenerated = useCallback(
    async (artifactId: string) => {
      if (!workspaceId || !onArtifactOpen) {
        return;
      }
      const activeWorkspaceId = workspaceId;
      try {
        const { artifact } = await contentClient.getArtifact(
          activeWorkspaceId,
          artifactId,
        );
        if (currentWorkspaceIdRef.current === activeWorkspaceId) {
          onArtifactOpen(artifact);
        }
      } catch (error) {
        toast.error(getErrorMessage(error, t("generate.openFailed")));
      }
    },
    [onArtifactOpen, workspaceId, t],
  );

  const editing = Boolean(
    addSourceDialog.isOpen ||
    editingSourceId ||
    readmeSource ||
    isCreateDirectoryOpen ||
    moveSource ||
    isManageConnectorsOpen ||
    connectorSettingsConnector ||
    isSkillsGalleryOpen ||
    isMcpMarketOpen,
  );
  const busy =
    isSubmitting ||
    isDeletingSelectedSources ||
    Object.values(rowBusyById).some(Boolean) ||
    Object.values(workfileBusyByPath).some(Boolean);
  const activityRef = useRef(onActivityChange);
  activityRef.current = onActivityChange;
  useEffect(() => {
    activityRef.current?.({ editing, busy });
  }, [editing, busy]);

  return (
    <>
      <aside
        data-testid="sources-hub"
        data-hub-presentation={variant}
        ref={hubRoot}
        onScrollCapture={(event) => {
          const target = event.target as HTMLElement;
          if (target.scrollHeight > target.clientHeight) {
            scrollPositions.current = {
              ...scrollPositions.current,
              [activeTab]: target.scrollTop,
            };
            viewRef.current?.({
              tab: activeTab,
              queries: searchQueries,
              scroll: scrollPositions.current,
            });
          }
        }}
        className={cn(
          "flex h-full shrink-0 flex-col overflow-x-hidden bg-card",
          variant !== "panel" ? "w-full min-w-0" : "w-[360px] border-l",
        )}
      >
        <div className="min-w-0 shrink-0 border-b px-3 py-3">
          <div
            className={cn(
              "flex min-w-0 items-start justify-between gap-2",
              variant === "window" && pendingSourceIds.length === 0 && "hidden",
            )}
          >
            <h2
              className={cn(
                "text-sm font-medium text-foreground",
                variant === "window" && "sr-only",
              )}
            >
              {t("hub.title")}
            </h2>
            <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-1.5">
              {pendingSourceIds.length > 0 ? (
                <span className="inline-flex max-w-32 items-center gap-1 truncate text-[10px] text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  {t("hub.syncing", { count: pendingSourceIds.length })}
                </span>
              ) : null}
              {onPopOut ? (
                <Button
                  aria-label={t("hub.openWindow")}
                  title={
                    editing || busy
                      ? t("hub.finishBeforeMove")
                      : t("hub.openWindow")
                  }
                  disabled={windowBusy || editing || busy}
                  className="size-7"
                  size="icon-xs"
                  variant="ghost"
                  type="button"
                  onClick={onPopOut}
                >
                  {windowBusy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <ExternalLink className="size-4" />
                  )}
                </Button>
              ) : null}
              {onClose ? (
                <Button
                  aria-label={t("hub.close")}
                  className="size-7"
                  onClick={onClose}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <X className="size-4" />
                </Button>
              ) : null}
            </div>
          </div>

          <div className={cn("relative", variant !== "window" && "mt-2")}>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-8 rounded-xl bg-muted/35 pr-8 pl-8 text-xs sm:pr-20"
              onChange={(e) => setActiveSearchQuery(e.target.value)}
              placeholder={t(`search.placeholder.${activeTab}`)}
              value={searchQuery}
            />
            <span className="pointer-events-none absolute top-1/2 right-7 hidden -translate-y-1/2 rounded-md bg-background/75 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground ring-1 ring-border/60 sm:inline-flex">
              {t(`tabs.${activeTab}`)}
            </span>
            {searchQuery && (
              <button
                className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => setActiveSearchQuery("")}
                type="button"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {executionError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {t("hub.executionError", { error: executionError })}
            </p>
          )}
          <div className="relative mt-2 border-t pt-2">
            <div
              className="subtle-scrollbar flex max-w-full flex-nowrap gap-1 overflow-x-auto overscroll-x-contain"
              onScroll={updateTabScrollState}
              ref={tabStripRef}
            >
              {tabs.map((tab) => (
                <button
                  className={cn(
                    "inline-flex shrink-0 items-center justify-center rounded-lg border px-2 py-1 text-[11px] whitespace-nowrap transition-colors",
                    activeTab === tab
                      ? "border-border bg-secondary text-foreground shadow-xs"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                  key={tab}
                  onClick={() => handleActiveTabChange(tab)}
                  type="button"
                >
                  <span>{t(`tabs.${tab}`)}</span>
                  {tabCounts[tab] !== undefined ? (
                    <span className="ml-1.5 text-[10px] text-current/70">
                      {tabCounts[tab]}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-2 bottom-0 left-0 w-8 bg-gradient-to-r from-background via-background/85 to-transparent opacity-0 transition-opacity",
                tabScrollState.canScrollLeft && "opacity-100",
              )}
            />
            <button
              aria-label={t("hub.scrollTabsLeft")}
              className={cn(
                "absolute top-2 bottom-0 left-0 flex items-center pr-2 text-muted-foreground transition-opacity hover:text-foreground",
                tabScrollState.canScrollLeft
                  ? "opacity-100"
                  : "pointer-events-none opacity-0",
              )}
              onClick={() => scrollTabStrip("left")}
              tabIndex={-1}
              type="button"
            >
              <ChevronLeft className="size-4 animate-scroll-hint-left" />
            </button>
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-2 right-0 bottom-0 w-8 bg-gradient-to-l from-background via-background/90 to-transparent opacity-0 transition-opacity",
                tabScrollState.canScrollRight && "opacity-100",
              )}
            />
            <button
              aria-label={t("hub.scrollTabsRight")}
              className={cn(
                "absolute top-2 right-0 bottom-0 flex items-center pl-2 text-muted-foreground transition-opacity hover:text-foreground",
                tabScrollState.canScrollRight
                  ? "opacity-100"
                  : "pointer-events-none opacity-0",
              )}
              onClick={() => scrollTabStrip("right")}
              tabIndex={-1}
              type="button"
            >
              <ChevronRight className="size-4 animate-scroll-hint-right" />
            </button>
          </div>
        </div>

        <div
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-x-hidden px-3 py-3",
            activeTab === "Sources" ? "overflow-hidden" : "overflow-y-auto",
          )}
        >
          {activeTab === "Sources" && (
            <section className="flex h-full min-h-0 flex-col space-y-1">
              <div className="mb-2 flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("tabs.Sources")}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {sources.length}
                  </span>
                  {deferredSearchQueries.Sources ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.found", { count: filteredSourceCount })}
                    </span>
                  ) : null}
                </div>
                <div className="flex min-h-8 shrink-0 items-center justify-end gap-1.5">
                  <Button
                    disabled={isLoading}
                    onClick={() => void refreshSources()}
                    size="icon-xs"
                    title={t("sources.refresh")}
                    type="button"
                    variant="ghost"
                  >
                    <RotateCcw
                      className={cn("size-3.5", isLoading && "animate-spin")}
                    />
                    <span className="sr-only">{t("sources.refresh")}</span>
                  </Button>
                  <Button
                    disabled={selectableSourceIds.length === 0}
                    onClick={handleToggleAllSources}
                    size="icon-xs"
                    title={
                      allSelectableSourcesSelected
                        ? t("sources.unselectAll")
                        : t("sources.selectAll")
                    }
                    type="button"
                    variant="ghost"
                  >
                    {allSelectableSourcesSelected ? (
                      <SquareMinus className="size-3.5" />
                    ) : (
                      <SquareCheckBig className="size-3.5" />
                    )}
                    <span className="sr-only">
                      {allSelectableSourcesSelected
                        ? t("sources.unselectAll")
                        : t("sources.selectAll")}
                    </span>
                  </Button>
                  <Button
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={
                      selectedSourceIdsForBulkDelete.length === 0 ||
                      isDeletingSelectedSources
                    }
                    onClick={() => setDeleteSelectedSourcesOpen(true)}
                    size="icon-xs"
                    title={t("sources.deleteSelected")}
                    type="button"
                    variant="ghost"
                  >
                    {isDeletingSelectedSources ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="size-3.5" />
                    )}
                    <span className="sr-only">
                      {t("sources.deleteSelected")}
                    </span>
                  </Button>
                  <Button
                    disabled={!workspaceId}
                    onClick={() => handleOpenCreateDirectory(null)}
                    size="icon-xs"
                    title={t("sources.createFolder")}
                    type="button"
                    variant="ghost"
                  >
                    <FolderPlus className="size-3.5" />
                    <span className="sr-only">{t("sources.createFolder")}</span>
                  </Button>
                  <GenerateMenu
                    onCreated={(artifactId) => void handleGenerated(artifactId)}
                    sources={generateSources}
                    threadId={mode === "thread" ? threadId : null}
                    workspaceId={workspaceId}
                  />
                  <Button
                    disabled={!workspaceId}
                    onClick={() => addSourceDialog.open(null)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <Upload className="size-3.5" />
                    {t("sources.addSource")}
                  </Button>
                  {discoveryAvailable ? (
                    <Button
                      disabled={!workspaceId}
                      onClick={() => setDiscoveryOpen(true)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <Search className="size-3.5" />
                      {t("discovery.add")}
                    </Button>
                  ) : null}
                  <ResearchEntry
                    available={discoveryAvailable}
                    disabled={!workspaceId}
                    onOpen={() => setResearchOpen(true)}
                  />
                </div>
              </div>

              {loadingError ? (
                <Alert className="mb-2" variant="destructive">
                  <AlertDescription>{loadingError}</AlertDescription>
                </Alert>
              ) : null}

              {isLoading ? (
                <div className="flex min-h-0 flex-1 items-center justify-center py-6 text-xs text-muted-foreground">
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  {t("sources.loading")}
                </div>
              ) : (
                <div className="min-h-0 flex-1">
                  <SourcesTab
                    editingId={editingSourceId}
                    editingTitle={editingTitle}
                    expandedDirectoryIds={expandedDirectoryIds}
                    onCancelRename={handleCancelRename}
                    onDelete={handleRequestDeleteSource}
                    onDownload={handleDownloadSource}
                    onEditReadme={handleOpenReadmeDialog}
                    onEditTitleChange={setEditingTitle}
                    onAddSource={addSourceDialog.open}
                    onCreateDirectory={handleOpenCreateDirectory}
                    onDirectoryExpandedChange={handleDirectoryExpandedChange}
                    onMove={handleOpenMoveDialog}
                    onPreview={handlePreviewSource}
                    onReindex={handleReindexSource}
                    onRetry={handleRetrySource}
                    onOpenConnectorSettings={handleOpenConnectorSettingsById}
                    onStartRename={handleStartRename}
                    onSubmitRename={handleSubmitRename}
                    onToggle={handleToggle}
                    rowBusyById={rowBusyById}
                    searchQuery={deferredSearchQuery}
                    selectedIds={selectedIds}
                    sourceTreeIndex={sourceTreeIndex}
                    userCollapsedDirectoryIds={userCollapsedDirectoryIds}
                  />
                </div>
              )}
            </section>
          )}

          {cloudWorkfiles && activeTab === "Files" && (
            <section className="space-y-1">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("tabs.Files")}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {t("counts.files", { count: workfiles.length })}
                  </span>
                  {deferredSearchQueries.Files ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.found", { count: filteredWorkfileCount })}
                    </span>
                  ) : null}
                </div>
                {workspaceId && threadId && (
                  <UploadFilesButton
                    workspaceId={workspaceId}
                    threadId={threadId}
                    onUploaded={() => void refreshWorkfiles()}
                  />
                )}
                <Button
                  onClick={() => void refreshWorkfiles()}
                  size="icon-xs"
                  title={t("files.refresh")}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcw className="size-3.5" />
                  <span className="sr-only">{t("files.refresh")}</span>
                </Button>
              </div>
              <p
                className="mb-2 text-xs text-muted-foreground"
                data-testid="workfiles-storage-source"
              >
                {t("files.storageNote")}
              </p>
              <WorkfilesTab
                files={workfiles}
                isLoading={isLoadingWorkfiles}
                loadingError={workfilesLoadingError}
                onDelete={setDeleteWorkfile}
                onOpen={handleOpenWorkfile}
                onRefresh={() => void refreshWorkfiles()}
                rowBusyByPath={workfileBusyByPath}
                searchQuery={deferredSearchQuery}
              />
            </section>
          )}

          {activeTab === "Files" &&
            !cloudWorkfiles &&
            (mode === "new" ? (
              <DraftFilesPanel
                key={workspaceId}
                context={draftWorkContext}
                onFolderChange={onWorkFolderChange}
                onChooseFolder={onChooseWorkFolder}
                searchQuery={deferredSearchQueries.Files}
              />
            ) : execution?.threadId === threadId &&
              execution.kind === "local" &&
              workspaceId &&
              threadId ? (
              <LocalFilesPanel
                key={threadId}
                workspaceId={workspaceId}
                threadId={threadId}
                variant="hub"
                computerName={execution.computerName}
                searchQuery={deferredSearchQueries.Files}
              />
            ) : (
              <p
                role={executionError ? "alert" : "status"}
                className="p-4 text-sm text-muted-foreground"
              >
                {executionError ?? t("files.loadingLocation")}
              </p>
            ))}

          {activeTab === "Artifacts" && (
            <section className="space-y-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("tabs.Artifacts")}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {t("counts.artifacts", { count: artifacts.length })}
                  </span>
                  {deferredSearchQueries.Artifacts ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.found", { count: filteredArtifactCount })}
                    </span>
                  ) : null}
                </div>
                <Button
                  className="size-7"
                  onClick={() => void refreshArtifacts()}
                  size="icon-xs"
                  title={t("artifacts.refresh")}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcw className="size-3.5" />
                  <span className="sr-only">{t("artifacts.refresh")}</span>
                </Button>
              </div>
              <ArtifactsTab
                artifacts={artifacts}
                hasMore={Boolean(artifactsNextCursor)}
                isLoading={isLoadingArtifacts}
                isLoadingMore={isLoadingMoreArtifacts}
                loadingError={artifactsLoadingError}
                onLoadMore={() => void loadMoreArtifacts()}
                onPreview={handlePreviewArtifact}
                openingArtifactId={openingArtifactId}
                onRefresh={() => void refreshArtifacts()}
                searchQuery={deferredSearchQuery}
                workspaceId={workspaceId}
              />
            </section>
          )}

          {activeTab === "Skills" && (
            <section className="space-y-1">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("tabs.Skills")}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {t("counts.available", { count: skillsForHub.length })}
                  </span>
                  {deferredSearchQueries.Skills ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.found", { count: filteredSkillCount })}
                    </span>
                  ) : null}
                  {selectedSkillIds.length > 0 ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.selected", { count: selectedSkillIds.length })}
                    </span>
                  ) : null}
                </div>
                <Button
                  onClick={() => setIsSkillsGalleryOpen(true)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <SkillIcon className="size-3.5" />
                  {t("skills.gallery")}
                </Button>
              </div>

              <SkillsTab
                disabledToolNames={disabledToolNames}
                onOpenSkill={setPreviewSkillCatalogId}
                onSkillSelectionChange={onSkillSelectionChange}
                onWorkspaceSkillEnabledChange={
                  handleWorkspaceSkillEnabledChange
                }
                searchQuery={deferredSearchQuery}
                selectedSkillIds={selectedSkillIds}
                skillIconsById={skillIconsById}
                skills={skillsForHub}
              />
            </section>
          )}

          {activeTab === "MCP" && (
            <section className="space-y-1">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("tabs.MCP")}
                  </h3>
                  <span className="text-[10px] text-muted-foreground">
                    {t("counts.installed", { count: mcpInstalls.length })}
                  </span>
                  {selectedMcpInstallIds.length + selectedMcpToolIds.length >
                  0 ? (
                    <span className="text-[10px] text-primary">
                      {t("counts.selected", {
                        count:
                          selectedMcpInstallIds.length +
                          selectedMcpToolIds.length,
                      })}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    onClick={() => void refreshMcpInstalls()}
                    size="icon-xs"
                    title={t("mcp.refresh")}
                    type="button"
                    variant="ghost"
                  >
                    <RotateCcw
                      className={cn("size-3.5", isLoadingMcp && "animate-spin")}
                    />
                    <span className="sr-only">{t("mcp.refresh")}</span>
                  </Button>
                  <Button
                    onClick={() => setIsMcpMarketOpen(true)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <McpIcon className="size-3.5" />
                    {t("mcp.market")}
                  </Button>
                </div>
              </div>

              <McpTab
                installs={mcpInstalls}
                isLoading={isLoadingMcp}
                loadingError={mcpLoadingError}
                onSelectionChange={onMcpSelectionChange}
                searchQuery={deferredSearchQuery}
                selectedInstallIds={selectedMcpInstallIds}
                selectedToolIds={selectedMcpToolIds}
              />
            </section>
          )}

          {activeTab === "Citations" && (
            <CitationsTab
              activeCitationChunkId={activeCitationChunkId}
              activeCitationIndex={activeCitationIndex}
              activeCitationItems={activeCitationItems}
              citationScope={citationScope}
              currentCitationItems={currentCitationItems}
              currentCitationMessageId={currentCitationMessageId}
              filteredCitationItems={filteredCitationItems}
              mode={mode}
              onCitationLocate={onCitationLocate}
              onCitationOpen={onCitationOpen}
              onScopeChange={setCitationScope}
              searchQuery={deferredSearchQueries.Citations}
              threadCitationItems={threadCitationItems}
            />
          )}

          {activeTab === "Connectors" && (
            <ConnectorsTab
              connectorBusyById={connectorBusyById}
              connectorReadinessById={connectorReadinessById}
              connectors={connectors}
              isLoading={isLoadingConnectors}
              loadingError={connectorsLoadingError}
              onConfigureConnector={openConnectorSettings}
              onManageConnectors={() => openManageConnectors("all")}
              onSyncConnector={(connector) =>
                void handleSyncConnector(connector)
              }
              onToggleConnectorStatus={(connector) =>
                void handleToggleConnectorStatus(connector)
              }
              webhookConfigsById={connectorWebhookConfigsById}
            />
          )}
        </div>
      </aside>

      <ManageConnectorsDialog
        accounts={connectorAccounts}
        availableConnectorTypes={availableConnectorTypes}
        connectorBusyById={connectorBusyById}
        connectorManifestInfoByType={connectorManifestInfoByType}
        connectorReadinessById={connectorReadinessById}
        connectors={connectors}
        connectorWaitingByType={connectorWaitingByType}
        initialTab={manageConnectorsInitialTab}
        isLoading={isLoadingConnectors}
        loadingError={connectorsLoadingError}
        onAddLoginFlow={handleAddLoginFlow}
        onCancelConnector={handleCancelConnector}
        onCheckCredential={handleCheckCredential}
        onCheckBookstack={handleCheckBookstack}
        onCheckDev={handleCheckDev}
        onCheckFeed={handleCheckFeed}
        onCheckForum={handleCheckForum}
        onCheckGhost={handleCheckGhost}
        onCheckSite={handleCheckSite}
        onConnectConnector={handleConnectConnector}
        onCopyWebhook={handleCopyWebhook}
        onCreateConnector={(item) => void handleCreateConnector(item)}
        onDisconnectConnector={setPendingDisconnectConnector}
        onOpenChange={setIsManageConnectorsOpen}
        onOpenSettings={openConnectorSettings}
        onSubmitBookstack={handleAddBookstack}
        onSubmitDev={handleAddDev}
        onSubmitCredential={handleAddCredential}
        onSubmitFeed={handleAddFeed}
        onSubmitForum={handleAddForum}
        onSubmitGhost={handleAddGhost}
        onSubmitSite={handleAddSite}
        onSyncConnector={(connector) => void handleSyncConnector(connector)}
        onToggleConnectorStatus={(connector) =>
          void handleToggleConnectorStatus(connector)
        }
        open={isManageConnectorsOpen}
        webhookConfigsById={connectorWebhookConfigsById}
        webhookEventsByConnectorId={connectorWebhookEventsById}
      />

      <ConnectorSettingsDialog
        activity={connectorSettingsActivity}
        activityError={connectorSettingsActivityError}
        connector={connectorSettingsConnector}
        connectorBusyById={connectorBusyById}
        connectorManifestInfoByType={connectorManifestInfoByType}
        connectorReadinessById={connectorReadinessById}
        isLoadingActivity={isLoadingConnectorSettingsActivity}
        onCopyWebhook={handleCopyWebhook}
        onDisconnect={setPendingDisconnectConnector}
        onOpenChange={(open) => {
          if (!open) {
            setConnectorSettingsConnectorId(null);
          }
        }}
        onReconnect={handleReconnectConnector}
        onSaveSettings={(connector, input) =>
          handleSaveConnectorSettings(connector, input)
        }
        onSyncConnector={(connector) => void handleSyncConnector(connector)}
        onToggleStatus={(connector) =>
          void handleToggleConnectorStatus(connector)
        }
        open={Boolean(connectorSettingsConnector)}
        selectionSpec={
          connectorSettingsConnector
            ? (selectionSpecByType[
                connectorSettingsConnector.raw.connectorType
              ] ?? null)
            : null
        }
        webhookConfig={
          connectorSettingsConnector
            ? (connectorWebhookConfigsById[connectorSettingsConnector.id] ??
              null)
            : null
        }
      />

      <RotateCredentialDialog
        configJson={rotateCredentialConnector?.raw.configJson ?? null}
        connectorName={rotateCredentialConnector?.name ?? ""}
        connectorType={rotateCredentialConnector?.raw.connectorType ?? null}
        initialUsername={
          rotateCredentialConnector?.raw.credentialDisplayName ?? null
        }
        onOpenChange={(open) => {
          if (!open) setRotateCredentialConnector(null);
        }}
        onRotate={(input) => {
          if (!rotateCredentialConnector) return Promise.resolve();
          return handleRotateCredential(rotateCredentialConnector, input);
        }}
        open={rotateCredentialConnector !== null}
      />

      <AddLoginFlowDialog
        onCancel={handleCancelLoginFlow}
        onConnected={handleLoginFlowConnected}
        onOpenChange={(open) => {
          if (!open) setLoginFlowState(null);
        }}
        onPoll={handlePollLoginFlow}
        onStart={handleStartLoginFlow}
        open={loginFlowState !== null}
        reconnect={
          loginFlowState?.mode === "reconnect"
            ? {
                connectorName: loginFlowState.connectorName ?? "",
                serverUrl: loginFlowState.serverUrl ?? "",
              }
            : null
        }
      />

      {workspaceId ? (
        <YouTubeListingDialog
          onImported={() => void refreshSources()}
          onOpenChange={(open) => {
            if (!open) setYouTubeListing(null);
          }}
          parentSourceId={youTubeListing?.parentSourceId ?? null}
          url={youTubeListing?.url ?? null}
          workspaceId={workspaceId}
        />
      ) : null}

      {workspaceId ? (
        <SourceDiscoveryDialog
          onImported={() => void refreshSources()}
          onOpenChange={setDiscoveryOpen}
          open={discoveryOpen}
          workspaceId={workspaceId}
        />
      ) : null}

      {workspaceId && discoveryAvailable ? (
        <ResearchDialog
          existingUrls={researchExistingUrls}
          onImported={() => void refreshSources()}
          onOpenChange={setResearchOpen}
          onSaved={() => void refreshSources()}
          open={researchOpen}
          workspaceId={workspaceId}
        />
      ) : null}

      <AddSourceDialog
        workspaceReady={Boolean(workspaceId)}
        addParentSourceId={addSourceDialog.parentSourceId}
        addTab={addSourceDialog.tab}
        fileInputRef={addSourceDialog.fileInputRef}
        files={addSourceDialog.files}
        isDragActive={addSourceDialog.isDragActive}
        isOpen={addSourceDialog.isOpen}
        isSubmitting={isSubmitting}
        onAddFiles={addSourceDialog.addFiles}
        onAddTabChange={addSourceDialog.setTab}
        onClose={addSourceDialog.close}
        onCreateTextSource={() => void handleCreateTextSource()}
        onCreateUrlSource={() => void handleCreateUrlSource()}
        onOpenYouTubeListing={(url) => {
          setYouTubeListing({
            url,
            parentSourceId: addSourceDialog.parentSourceId,
          });
          addSourceDialog.close(false);
        }}
        onDragEnter={addSourceDialog.handleDragEnter}
        onDragLeave={addSourceDialog.handleDragLeave}
        onDragOver={addSourceDialog.handleDragOver}
        onDrop={addSourceDialog.handleDrop}
        onRemoveFile={addSourceDialog.removeFile}
        onTextContentChange={addSourceDialog.setTextContent}
        onTextTitleChange={addSourceDialog.setTextTitle}
        onUploadFiles={() => void handleUploadFiles()}
        onUrlTitleChange={addSourceDialog.setUrlTitle}
        onUrlValueChange={addSourceDialog.setUrlValue}
        sources={sources}
        textContent={addSourceDialog.textContent}
        textTitle={addSourceDialog.textTitle}
        uploadProgress={addSourceDialog.uploadProgress}
        urlTitle={addSourceDialog.urlTitle}
        urlValue={addSourceDialog.urlValue}
      />

      <CreateDirectoryDialog
        directoryContext={directoryContext}
        directoryParentSourceId={directoryParentSourceId}
        directoryTitle={directoryTitle}
        isOpen={isCreateDirectoryOpen}
        isSubmitting={isSubmitting}
        onContextChange={setDirectoryContext}
        onCreate={() => void handleCreateDirectory()}
        onOpenChange={setIsCreateDirectoryOpen}
        onParentChange={setDirectoryParentSourceId}
        onTitleChange={setDirectoryTitle}
        sources={sources}
      />

      <MoveSourceDialog
        isSubmitting={isSubmitting}
        moveParentSourceId={moveParentSourceId}
        moveSource={moveSource}
        onMove={() => void handleMoveSource()}
        onMoveSourceChange={setMoveParentSourceId}
        onOpenChange={(open) => {
          if (!open) {
            setMoveSource(null);
            setMoveParentSourceId(null);
          }
        }}
        sources={sources}
      />

      <ReadmeDialog
        isSubmitting={isSubmitting}
        onContentChange={setReadmeContent}
        onOpenChange={(open) => {
          if (!open) {
            setReadmeSource(null);
            setReadmeContent("");
          }
        }}
        onSave={() => void handleUpdateReadme()}
        readmeContent={readmeContent}
        readmeSource={readmeSource}
      />

      <SourcePreviewPanel
        // Only the drawer has something to close: it covers the message box
        // the question was just put into.
        onAskQuestion={variant === "drawer" ? onClose : undefined}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewSource(null);
          }
        }}
        onOpenSource={(target) => setPreviewSource(minimalSourceItem(target))}
        onSourceChanged={() => void refreshSources()}
        open={Boolean(previewSource)}
        source={previewSource}
        workspaceId={workspaceId}
      />

      <WorkfilePreviewDialog
        onOpenChange={(open) => {
          if (!open) {
            setPreviewWorkfile(null);
          }
        }}
        previewWorkfile={previewWorkfile}
      />

      <DeleteSourceDialog
        deleteSource={deleteSource}
        onConfirm={(source) => void handleConfirmDeleteSource(source)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteSource(null);
          }
        }}
        rowBusyById={rowBusyById}
      />

      <DeleteSelectedSourcesDialog
        count={selectedSourceIdsForBulkDelete.length}
        isDeleting={isDeletingSelectedSources}
        onConfirm={() => void handleConfirmDeleteSelectedSources()}
        onOpenChange={(open) => {
          if (!isDeletingSelectedSources) {
            setDeleteSelectedSourcesOpen(open);
          }
        }}
        open={deleteSelectedSourcesOpen}
      />

      <DeleteWorkfileDialog
        deleteWorkfile={deleteWorkfile}
        onConfirm={() => void handleConfirmDeleteWorkfile()}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteWorkfile(null);
          }
        }}
        workfileBusyByPath={workfileBusyByPath}
      />

      <ConnectorDisconnectDialog
        broker={
          pendingDisconnectConnector
            ? (connectorManifestInfoByType[
                pendingDisconnectConnector.raw.connectorType
              ]?.broker ?? null)
            : null
        }
        connector={pendingDisconnectConnector}
        hardDelete={disconnectConnectorHardDelete}
        isBusy={Boolean(
          pendingDisconnectConnector &&
          connectorBusyById[pendingDisconnectConnector.id],
        )}
        onConfirm={() => void handleConfirmDisconnectConnector()}
        onHardDeleteChange={setDisconnectConnectorHardDelete}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDisconnectConnector(null);
            setDisconnectConnectorHardDelete(false);
          }
        }}
      />

      <SkillReadmeDialog
        catalogId={previewSkillCatalogId}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewSkillCatalogId(null);
          }
        }}
        open={Boolean(previewSkillCatalogId)}
        workspaceId={workspaceId}
      />

      <Dialog onOpenChange={setIsSkillsGalleryOpen} open={isSkillsGalleryOpen}>
        <DialogContent
          className="grid h-[min(780px,calc(100svh-2rem))] w-[min(1240px,calc(100vw-2rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0"
          constrainWidth={false}
        >
          <DialogHeader className="border-b px-5 py-4 text-left">
            <DialogTitle>{t("skills.galleryDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("skills.galleryDialogDescription", {
                workspace:
                  workspaceName || t("skills.currentWorkspaceFallback"),
              })}
            </DialogDescription>
          </DialogHeader>
          <SkillsGallery
            className="min-h-0"
            lockWorkspace
            onCatalogChange={onSkillsCatalogChange}
            variant="modal"
            workspaceId={workspaceId}
            workspaceName={workspaceName}
          />
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          setIsMcpMarketOpen(open);
          // Reflect any installs/credentials changed in the market back into the
          // MCP tab as soon as the dialog is dismissed.
          if (!open) {
            void refreshMcpInstalls();
          }
        }}
        open={isMcpMarketOpen}
      >
        <DialogContent
          className="grid h-[min(780px,calc(100svh-2rem))] w-[min(1240px,calc(100vw-2rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0"
          constrainWidth={false}
        >
          <DialogHeader className="border-b px-5 py-4 text-left">
            <DialogTitle>{t("mcp.marketDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("mcp.marketDialogDescription", {
                workspace:
                  workspaceName || t("skills.currentWorkspaceFallback"),
              })}
            </DialogDescription>
          </DialogHeader>
          {/* Flex + clip so McpMarket's flex-1 gets a bounded height and its own
              ScrollAreas handle scrolling — the filter sidebar stays fixed while
              only the card grid scrolls. overflow-auto here let the whole panel
              scroll as one, dragging the sidebar out of view. */}
          <div className="flex min-h-0 overflow-hidden">
            <McpMarket />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
