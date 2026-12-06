"use client";
import { sanitizeClientErrorMessage } from "../../_components/chat-canvas/client-error-message";

import { synchronizeHubBeforeSend } from "../../../../../lib/hub-send-barrier";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { authClient } from "../../../../../lib/auth-client";
import {
  planQueuedSendRetry,
  shouldQueueSend,
  type QueuedSend,
} from "./chat-send-queue";
import { releaseWebPages } from "./web-page-send";
import type { useDashboardChatState } from "../../../_components/dashboard-chat-state";
import {
  DASHBOARD_WORKSPACE_SHORTCUT_LIMIT,
  getDashboardWorkspaceShortcutKeys,
  useDashboardShortcuts,
  useDashboardShortcutsOpenListener,
  useDashboardShortcutPlatform,
  type DashboardShortcutDefinition,
} from "../../../_components/dashboard-shortcuts";
import type {
  ArtifactStatusSnapshot,
  ChatSendInput,
  ToolConfirmationInterventionSignal,
} from "../../_components/chat-canvas";
import {
  EMPTY_ACTIVE_CONNECTOR_TOOLS,
  resolveActiveConnectorToolState,
  type ActiveConnectorToolState,
} from "../../_components/connector-agent-tools";
import { useDesktopAuthDeepLink } from "../../../../../lib/use-desktop-auth-deep-link";
import {
  browserDevicesClient,
  contentClient,
  connectorsClient,
} from "../../../../../lib/sdk";
import type { ChatBrowserDevice } from "../../_components/chat-browser-picker";
import type { SourceConnector } from "@sourceweft/sdk";
import {
  resolveOtherUserRunActive,
  resolveWaitingForApprovalRun,
  useChatStreamRunnerControl,
} from "../chat-stream-runner-control";
import { useAttachReattach } from "./use-attach-reattach";
import { useThreadBootstrap } from "./use-thread-bootstrap";
import { useThreadMessages } from "./use-thread-messages";
import { useThreadRoom } from "./use-thread-room";
import { useThreadPresence } from "./use-thread-presence";
import { useThreadModels } from "./use-thread-models";
import { useThreadPreviews } from "./use-thread-previews";
import { useThreadSources } from "./use-thread-sources";
import {
  useThreadStreamAction,
  type ThreadStreamActionInput,
} from "./use-thread-stream-action";
import { useThreadVersioning } from "./use-thread-versioning";
import {
  createDurableRunKey,
  getDisplayErrorMessage,
  throwStreamRequestError,
} from "./message-normalizers";

// Client-orchestrated turn-taking: when two clients' queued sends auto-fire on
// the same free window, the 409 loser re-queues (front, stable key) with a small
// backoff so it never becomes a tight loop, and drops after a bounded retry.
const QUEUED_SEND_RETRY_BACKOFF_MS = 500;
const QUEUED_SEND_MAX_ATTEMPTS = 8;
import { collectPendingArtifacts } from "../../_components/chat-canvas/artifact-progress-tracker";
import { isArtifactSnapshotTerminal } from "../../_components/chat-canvas/artifact-work-state";
import { mapArtifactStatusSnapshot } from "../../_components/chat-canvas/map-artifact-status-snapshot";
import { hasActivelyRunningToolWork } from "../../_components/chat-canvas/tool-confirmation-state";
import { resolveMessageVersionRunLifecycle } from "../../_components/chat-canvas/thread-run-state";
import {
  buildToolConfirmationResumeStreamInput,
  createToolConfirmationResumeQueueState,
  flushPendingToolConfirmationResume,
  resolveToolConfirmationResumeRequest,
  type ToolConfirmationResumeRequest,
  type ToolConfirmationResumeQueueState,
} from "./tool-confirmation-resume-queue";
import {
  resolveContextSourceIds,
  resolveEditSourceIds,
  resolveRefreshSourceIds,
} from "./message-groups";
import { mergeSourceIds, shouldResetThreadLocalState } from "./thread-utils";
import { resolveChatUiState } from "../../_components/chat-ui-state";
import { findChatItem } from "../../../_components/dashboard-chat-items";
import { isHostOwnedChat } from "../../../_components/host-owned-chat";
import {
  canToggleThreadMemory,
  resolveThreadMemoryEnabled,
} from "../../../_components/thread-memory";
import { useUnlistedHostOwnedThread } from "./host-owned-thread";
import {
  isEmbedMode,
  joinPathAndQuery,
  readAgentParam,
  withAgentParam,
} from "../../../../../lib/thread-embed-params";
import type { ChatHubSubagentPanel } from "../../_components/chat-hub-context";
import { useWorkspaceLayout } from "../../../_components/dashboard-workspace-layout";

type DashboardChatState = ReturnType<typeof useDashboardChatState>;

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

import { useLocalConversationStatus } from "../../_components/local-conversation-status";

export function useThreadPageController({
  dashboardState,
  router,
  threadId,
}: {
  dashboardState: DashboardChatState;
  router: AppRouterInstance;
  threadId: string;
}) {
  const {
    archivedChats,
    privateChats,
    hasMorePrivateChats,
    hasWorkspaceHydrated,
    isWorkspaceHydrating,
    isLoadingPrivateChats,
    pendingWorkspaceId,
    sharedChats,
    sourcesVisible,
    switchWorkspace,
    toggleSourcesVisible,
    updateChatTitle,
    updateChatSourceCount,
    setThreadMemoryEnabled,
    memoryOverrides,
    rememberChatPreferences,
    workspaceId,
    workspaceName,
    workspaces,
  } = dashboardState;
  const t = useTranslations("dashboardChat");
  const tErrors = useTranslations("dashboardChatCanvas");
  const displayStreamError = useCallback(
    (error: unknown) => {
      const message = getDisplayErrorMessage(error);
      return sanitizeClientErrorMessage(message, tErrors) ?? message;
    },
    [tErrors],
  );

  // The thread may be a sub-agent conversation nested under another chat, so
  // look one level down as well as at the top level.
  const listedChatItem = findChatItem(
    [...privateChats, ...sharedChats],
    threadId,
  );
  // The assistant's Router conversation is never in the chat list; look a
  // host-owned thread up on its own so it opens (read-only) instead of
  // reading as missing.
  const unlistedHostOwned = useUnlistedHostOwnedThread({
    workspaceId,
    threadId,
    listed: Boolean(listedChatItem),
    listsSettled:
      hasWorkspaceHydrated &&
      !isWorkspaceHydrating &&
      !isLoadingPrivateChats &&
      !pendingWorkspaceId,
  });
  const chatItem = listedChatItem ?? unlistedHostOwned.item;
  const threadTitle = chatItem?.title ?? t("thread.fallbackTitle");
  const isScheduledRun = chatItem?.origin === "scheduled";
  // A workspace assistant's own conversation takes no messages from members.
  const hostOwnedOrigin = isHostOwnedChat(chatItem)
    ? (chatItem?.origin ?? null)
    : null;
  const parentThreadId = chatItem?.parentThreadId ?? null;
  // A sub-agent conversation shows where it came from. The parent's title is
  // whatever the sidebar currently knows, with a neutral fallback until then.
  const parentThread = useMemo(() => {
    if (!parentThreadId) {
      return null;
    }
    const parent = findChatItem(
      [...privateChats, ...sharedChats, ...archivedChats],
      parentThreadId,
    );
    return {
      id: parentThreadId,
      title: parent?.title ?? t("subagent.parentChatFallback"),
    };
  }, [archivedChats, parentThreadId, privateChats, sharedChats, t]);
  const openParentThread = useCallback(() => {
    if (parentThreadId) {
      router.push(`/dashboard/chat/${parentThreadId}`);
    }
  }, [parentThreadId, router]);
  // A thread is its own route, so a separate window is just that route.
  const openThreadInNewWindow = useCallback(() => {
    window.open(`/dashboard/chat/${threadId}`, "_blank", "noopener,noreferrer");
  }, [threadId]);

  const searchParams = useSearchParams();
  // Framed inside a sub-agent panel: show the conversation alone and never
  // open panels of our own (a panel inside a panel would recurse).
  const embedMode = isEmbedMode(searchParams);
  // The URL names which sub-agent conversation is open beside this thread, so
  // the panel survives a reload and can be linked to; local state only mirrors
  // it so switching feels immediate.
  const agentParam = readAgentParam(searchParams);
  const [openSubagentId, setOpenSubagentId] = useState<string | null>(
    () => agentParam,
  );
  useEffect(() => {
    setOpenSubagentId(agentParam);
  }, [agentParam]);
  const subagentChildren = useMemo(
    () =>
      (chatItem?.children ?? []).map((child) => ({
        id: child.id,
        title: child.title,
      })),
    [chatItem?.children],
  );
  const syncAgentParam = useCallback(
    (agentId: string | null) => {
      router.replace(
        joinPathAndQuery(
          `/dashboard/chat/${threadId}`,
          withAgentParam(searchParams, agentId),
        ),
        { scroll: false },
      );
    },
    [router, searchParams, threadId],
  );
  const openSubagent = useCallback(
    (agentId: string) => {
      if (embedMode) {
        return;
      }
      setOpenSubagentId(agentId);
      syncAgentParam(agentId);
    },
    [embedMode, syncAgentParam],
  );
  const closeSubagent = useCallback(() => {
    setOpenSubagentId(null);
    syncAgentParam(null);
  }, [syncAgentParam]);
  const openSubagentInNewWindow = useCallback((agentId: string) => {
    window.open(`/dashboard/chat/${agentId}`, "_blank", "noopener,noreferrer");
  }, []);
  const subagentPanel = useMemo<ChatHubSubagentPanel | null>(() => {
    if (embedMode || !openSubagentId) {
      return null;
    }
    return {
      threadId: openSubagentId,
      title:
        subagentChildren.find((child) => child.id === openSubagentId)?.title ??
        t("subagent.fallbackTitle"),
      siblings: subagentChildren,
      onSelect: openSubagent,
      onClose: closeSubagent,
      onOpenInNewWindow: openSubagentInNewWindow,
    };
  }, [
    closeSubagent,
    embedMode,
    openSubagent,
    openSubagentId,
    openSubagentInNewWindow,
    subagentChildren,
    t,
  ]);

  const {
    canDockHub: isPersistentLayout,
    canDockPreview: isDesktopPanel,
    ready: layoutReady,
    setHubDrawerOpen,
  } = useWorkspaceLayout();
  const handledConnectorOAuthHubRef = useRef(false);
  const [workfilesRefreshKey, setWorkfilesRefreshKey] = useState(0);
  const [artifactsRefreshKey, setArtifactsRefreshKey] = useState(0);
  const [artifactStatuses, setArtifactStatuses] = useState<
    ReadonlyMap<string, ArtifactStatusSnapshot>
  >(new Map());
  const artifactPollInFlightRef = useRef(false);
  const [composerInitialInput, setComposerInitialInput] = useState("");
  const [composerInitialCommand, setComposerInitialCommand] = useState<
    ChatSendInput["command"] | null
  >(null);
  const [composerResetKey, setComposerResetKey] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [loadedThreadMessagesKey, setLoadedThreadMessagesKey] = useState<
    string | null
  >(null);
  const [activeConnectorTools, setActiveConnectorTools] =
    useState<ActiveConnectorToolState>(EMPTY_ACTIVE_CONNECTOR_TOOLS);
  const [
    toolConfirmationInterventionSignal,
    setToolConfirmationInterventionSignal,
  ] = useState<ToolConfirmationInterventionSignal | null>(null);
  const toolConfirmationResumeQueueRef =
    useRef<ToolConfirmationResumeQueueState>(
      createToolConfirmationResumeQueueState(),
    );

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!layoutReady || handledConnectorOAuthHubRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const oauthStatus = params.get("connector_oauth");
    if (oauthStatus === "success" || oauthStatus === "error") {
      handledConnectorOAuthHubRef.current = true;
      if (isPersistentLayout) {
        if (!sourcesVisible) {
          toggleSourcesVisible();
        }
      } else {
        setHubDrawerOpen(true);
      }
    }
  }, [
    layoutReady,
    isPersistentLayout,
    setHubDrawerOpen,
    sourcesVisible,
    toggleSourcesVisible,
  ]);

  useDashboardShortcutsOpenListener(() => setShortcutsOpen(true));

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingAssistantMessageId, setEditingAssistantMessageId] = useState<
    string | null
  >(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingBranchIndex, setEditingBranchIndex] = useState<number | null>(
    null,
  );

  const {
    activeMcpInstallIds,
    activeMcpToolIds,
    activeSkillIds,
    activeSourceIds,
    sourceSelectionReady,
    sourceSelectionRevision,
    availableSkills,
    hubSkills,
    capabilityCatalog,
    disabledToolNames,
    effectiveActiveSkillIds,
    handleLibrarySourcesLoad,
    handleLibrarySourcesMerge,
    hasCachedWorkspaceSources,
    initialSourcesForWorkspace,
    librarySources,
    loadAvailableSkills,
    loadSourceMentions,
    persistActiveSourceIds,
    selectedSources,
    setActiveMcpInstallIds,
    setActiveMcpToolIds,
    handleSkillSelectionChange,
    setDisabledToolNames,
  } = useThreadSources({ threadId, workspaceId });
  const handleConnectorsChange = useCallback(
    (connectors: SourceConnector[]) => {
      setActiveConnectorTools(resolveActiveConnectorToolState(connectors));
    },
    [],
  );
  const handleMcpSelectionChange = useCallback(
    (selection: { installIds?: string[]; toolIds?: string[] }) => {
      setActiveMcpInstallIds(selection.installIds ?? []);
      setActiveMcpToolIds(selection.toolIds ?? []);
    },
    [setActiveMcpInstallIds, setActiveMcpToolIds],
  );

  const {
    availableModels,
    byokCredentials,
    byokModelConfig,
    byokModels,
    byokProviders,
    catalogKindEnabled,
    composerOptions,
    handleComposerOptionsChange,
    handleModelSelect,
    handleThreadByokSelect,
    handleThinkingSettingsChange,
    searchEnabled,
    modelCatalogStatus,
    selectedByokModels,
    selectedModels,
    setAvailableModels,
    setBaseSelectedModels,
    setByokCredentials,
    setByokModelConfig,
    setByokModels,
    setByokProviders,
    setCatalogKindEnabled,
    setComposerOptions,
    setHasSavedThinkingPreference,
    setModelSelectionSources,
    setSearchEnabled,
    setSelectedByokModels,
    setSelectedModels,
    setStreamWithSelectedLlm,
    setThinkingSettings,
    streamWithSelectedLlm,
    thinkingSettings,
  } = useThreadModels({
    availableSkills,
    effectiveActiveSkillIds,
    onChatPreferencesChange: rememberChatPreferences,
    threadId,
    workspaceId,
  });

  const {
    attachedRunKeyRef,
    activeThreadRun,
    activeThreadRunRef,
    isStreamingRef,
    chatExecutionState,
    clearAttachedRunKeyIfCurrent,
    clearRunIfCurrent,
    clearTerminalLocalRunState,
    isStopping,
    isStreaming,
    markRunStarted,
    markRunStopped,
    markRunTerminal,
    setActiveThreadRun,
    stopStreaming: stopRunStreaming,
    updateActiveRunIfCurrent,
  } = useChatStreamRunnerControl({
    getDisplayErrorMessage: displayStreamError,
    threadId,
    throwStreamRequestError,
    workspaceId,
  });

  const streamThreadActionRef = useRef<
    ((input: ThreadStreamActionInput) => Promise<void>) | null
  >(null);
  const {
    appendNewerThreadMessages,
    isActiveRunLookupPending,
    isLoadingOlderMessages,
    loadOlderThreadMessages,
    loadThreadMessages,
    loadThreadMessagesWithResult,
    mergeStreamingAssistantIntoMessages,
    messages,
    latestRunFailure,
    setLatestRunFailure,
    olderMessagesCursor,
    threadUsedBrowser,
    reconcileCommittedArtifactOutputs,
    setMessages,
    supersedeInFlightThreadMessageLoads,
    setStreamingAssistantSnapshot,
  } = useThreadMessages({
    activeThreadRunRef,
    attachedRunKeyRef,
    clearTerminalLocalRunState,
    setActiveThreadRun,
    streamThreadActionRef,
    threadId,
    workspaceId,
  });

  const {
    activeAssistantVersion,
    assistantVersionById,
    activeVersionByGroup,
    displayedCitations,
    handleActiveVersionChange,
    messageGroups,
    pendingLatestVersionSelectionRef,
    resetVersioningState,
    setActiveVersionByGroup,
    threadCitations,
  } = useThreadVersioning({
    isStreaming,
    mergeStreamingAssistantIntoMessages,
    messages,
  });

  // Use merged messages to include the streaming snapshot for live-turn artifact
  // tracking. mergeStreamingAssistantIntoMessages is memoized on the streaming
  // snapshot, so its identity change is exactly what should recompute this.
  const mergedMessages = useMemo(
    () => mergeStreamingAssistantIntoMessages(messages),
    [messages, mergeStreamingAssistantIntoMessages],
  );

  const pendingArtifacts = useMemo(
    () => collectPendingArtifacts(mergedMessages, artifactStatuses),
    [artifactStatuses, mergedMessages],
  );

  const pendingArtifactIds = useMemo(
    () => pendingArtifacts.map((artifact) => artifact.artifactId),
    [pendingArtifacts],
  );

  const hasActivelyRunningToolWorkState = useMemo(
    () =>
      hasActivelyRunningToolWork({
        artifactStatuses,
        messages: messageGroups.flatMap((group) =>
          group.versions.map((version) => ({
            toolCalls: version.toolCalls,
            runLifecycle: resolveMessageVersionRunLifecycle({
              activeThreadRun,
              isStreaming,
              version,
            }),
          })),
        ),
      }),
    [activeThreadRun, artifactStatuses, isStreaming, messageGroups],
  );

  // Use ref to avoid re-creating callback when pendingArtifactIds changes
  const pendingArtifactIdsRef = useRef<string[]>([]);
  pendingArtifactIdsRef.current = pendingArtifactIds;

  const refreshArtifactStatuses = useCallback(async () => {
    const artifactIds = pendingArtifactIdsRef.current;
    if (
      !workspaceId ||
      artifactIds.length === 0 ||
      artifactPollInFlightRef.current
    ) {
      return;
    }

    artifactPollInFlightRef.current = true;
    const activeWorkspaceId = workspaceId;
    try {
      const results = await Promise.allSettled(
        artifactIds.map(async (artifactId) => {
          const result = await contentClient.getArtifact(
            activeWorkspaceId,
            artifactId,
          );
          return {
            artifactId,
            snapshot: mapArtifactStatusSnapshot(result.artifact),
          };
        }),
      );

      setArtifactStatuses((current) => {
        const next = new Map(current);
        results.forEach((result) => {
          if (result.status === "fulfilled") {
            next.set(result.value.snapshot.id, result.value.snapshot);
          }
        });
        return next;
      });

      if (
        results.some(
          (result) =>
            result.status === "fulfilled" &&
            isArtifactSnapshotTerminal(result.value.snapshot),
        )
      ) {
        setArtifactsRefreshKey((value) => value + 1);
      }
    } finally {
      artifactPollInFlightRef.current = false;
    }
  }, [workspaceId]); // Only depend on workspaceId, not pendingArtifactIds

  const clearEditingState = useCallback(() => {
    setEditingMessageId(null);
    setEditingAssistantMessageId(null);
    setEditingGroupId(null);
    setEditingBranchIndex(null);
  }, []);

  const cancelEditing = useCallback(() => {
    clearEditingState();
    setComposerInitialInput("");
    setComposerInitialCommand(null);
    setComposerResetKey((value) => value + 1);
  }, [clearEditingState]);

  const {
    activeCitationIndex,
    handleArtifactPreview,
    handleCitationClick,
    handleSourceHubCitationOpen,
    handleSourcePreview,
    handleWorkfilePreview,
    highlightedMessageId,
    previewArtifact,
    previewCitation,
    previewSource,
    previewWorkfile,
    scrollToMessage,
    setPreviewArtifact,
    setPreviewCitation,
    setPreviewSource,
    setPreviewWorkfile,
  } = useThreadPreviews({
    activeAssistantVersionId: activeAssistantVersion?.id ?? null,
    displayedCitations,
    sourcesVisible,
    threadId,
    toggleSourcesVisible,
    workspaceId,
  });

  useDesktopAuthDeepLink("/dashboard");

  useEffect(() => {
    if (!workspaceId) {
      setActiveConnectorTools(EMPTY_ACTIVE_CONNECTOR_TOOLS);
      return;
    }

    let cancelled = false;
    void connectorsClient
      .list(workspaceId)
      .then((result) => {
        if (!cancelled) {
          setActiveConnectorTools(
            resolveActiveConnectorToolState(result.items),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setActiveConnectorTools(EMPTY_ACTIVE_CONNECTOR_TOOLS);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  // Ownership of the active run drives whether *this* member's composer is
  // locked. Another member's run on a shared thread is followed live but never
  // locks our composer; our own run (and an optimistic run whose initiator is
  // not yet attributed) still locks as before.
  const { data: chatSessionData, isPending: isChatSessionPending } =
    authClient.useSession();
  const currentUserId = chatSessionData?.user?.id ?? null;
  const otherUserRunActive = resolveOtherUserRunActive({
    activeThreadRun,
    currentUserId,
    sessionPending: isChatSessionPending,
  });

  // The per-chat memory toggle in the header shares both its state and its
  // write with the sidebar menu: the label resolves through the same overrides
  // map, and the toggle goes through the one shared action (one write in flight
  // per thread), so the two surfaces can never disagree.
  const threadMemoryEligible =
    Boolean(listedChatItem) &&
    canToggleThreadMemory(listedChatItem!, currentUserId);
  const threadMemoryEnabled = listedChatItem
    ? resolveThreadMemoryEnabled(listedChatItem, memoryOverrides)
    : true;
  const toggleThreadMemory = useCallback(async () => {
    try {
      await setThreadMemoryEnabled(threadId, !threadMemoryEnabled);
    } catch {
      toast.error(t("thread.memoryError"));
    }
  }, [setThreadMemoryEnabled, threadId, threadMemoryEnabled, t]);
  const threadMemory = threadMemoryEligible
    ? { enabled: threadMemoryEnabled, onToggle: toggleThreadMemory }
    : null;

  // The per-chat browser picker shares the memory control's gate (creator-only,
  // private, non host-owned, top-level), and is offered only when the account
  // has at least one connected browser. Only the creator ever learns or changes
  // the binding; the server enforces the same rules (Issue #810).
  const browserPickerEligible =
    Boolean(listedChatItem) &&
    canToggleThreadMemory(listedChatItem!, currentUserId);
  const [browserDevices, setBrowserDevices] = useState<ChatBrowserDevice[]>([]);
  const [threadBrowserDeviceId, setThreadBrowserDeviceId] = useState<
    string | null
  >(null);
  const [threadBrowserBusy, setThreadBrowserBusy] = useState(false);
  useEffect(() => {
    if (!browserPickerEligible) {
      setBrowserDevices([]);
      setThreadBrowserDeviceId(null);
      return;
    }
    let active = true;
    void Promise.all([
      browserDevicesClient.list(),
      browserDevicesClient.getThreadBrowser(threadId),
    ]).then(
      ([list, binding]) => {
        if (!active) return;
        setBrowserDevices(
          list.devices.map((device) => ({
            id: device.id,
            name: device.name,
            online: device.online,
          })),
        );
        setThreadBrowserDeviceId(binding.browser?.deviceId ?? null);
      },
      () => {
        if (active) setBrowserDevices([]);
      },
    );
    return () => {
      active = false;
    };
  }, [browserPickerEligible, threadId]);
  const selectThreadBrowser = useCallback(
    async (deviceId: string | null) => {
      setThreadBrowserBusy(true);
      try {
        const { browser } = await browserDevicesClient.setThreadBrowser(
          threadId,
          { deviceId },
        );
        setThreadBrowserDeviceId(browser?.deviceId ?? null);
      } catch {
        toast.error(t("thread.browserError"));
      } finally {
        setThreadBrowserBusy(false);
      }
    },
    [threadId, t],
  );
  const threadBrowser =
    browserPickerEligible && browserDevices.length > 0
      ? {
          devices: browserDevices,
          selectedDeviceId: threadBrowserDeviceId,
          onSelect: selectThreadBrowser,
          busy: threadBrowserBusy,
        }
      : null;

  // Presence + typing state, fed by the room SSE below (opens no stream itself).
  const { presentViewers, typingViewers, onPresence, onTyping, notifyTyping } =
    useThreadPresence({ workspaceId, threadId, currentUserId });

  // Live collaboration: subscribe to the thread room so another member's run
  // (or a new message) is reflected without a refresh — which also lets the
  // send-queue engage when the thread was already open — plus presence/typing.
  useThreadRoom({
    workspaceId,
    threadId,
    activeThreadRunRef,
    attachedRunKeyRef,
    isStreamingRef,
    setActiveThreadRun,
    setLatestRunFailure,
    clearRunIfCurrent,
    appendNewerMessages: appendNewerThreadMessages,
    reconcileCommittedArtifactOutputs,
    onPresence,
    onTyping,
  });

  // Turn-taking is client-orchestrated: sending while any run is active on the
  // thread (ours or another member's) parks the message in a FIFO here and
  // auto-sends the front of the queue whenever the thread frees. The server
  // stays one-run-per-thread; this just turns the 409 backstop into a queue.
  // `pendingSendsRef` is the source of truth for the auto-send effect (no stale
  // closures); `queuedSends` mirrors it for rendering the pending list.
  const pendingSendsRef = useRef<QueuedSend[]>([]);
  const [queuedSends, setQueuedSends] = useState<QueuedSend[]>([]);
  const localConversationStatus = useLocalConversationStatus(
    workspaceId,
    threadId,
  );
  const [localQueuePaused, setLocalQueuePaused] = useState(false);
  useEffect(() => {
    if (!localConversationStatus.ready && pendingSendsRef.current.length)
      setLocalQueuePaused(true);
  }, [localConversationStatus.ready]);
  const queuedSendIdRef = useRef(0);
  // Until this timestamp the auto-send effect must not fire — the load-bearing
  // guard that turns a 409 re-queue into a paced retry rather than a hot loop.
  const retryBackoffUntilRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);

  const { attachReattach, handleStopStreaming } = useAttachReattach({
    activeThreadRunRef,
    displayStreamError,
    loadThreadMessages: loadThreadMessagesWithResult,
    markRunStopped,
    stopRunStreaming,
    threadId,
    workspaceId,
  });

  const { streamThreadAction } = useThreadStreamAction({
    attachReattach,
    catalogKindEnabled,
    clearAttachedRunKeyIfCurrent,
    clearEditingState,
    clearRunIfCurrent,
    currentUserId,
    librarySources,
    loadThreadMessages,
    markRunStarted,
    markRunTerminal,
    messages,
    onToolConfirmationRequested: ({
      assistantMessageId,
      liveConfirmations,
      mode,
      runKey,
      threadRunId,
    }) => {
      setActiveThreadRun((current) =>
        resolveWaitingForApprovalRun({
          assistantMessageId,
          current,
          durableRunKey: runKey,
          mode,
          threadRunId,
        }),
      );
      setToolConfirmationInterventionSignal({
        id: [
          runKey,
          assistantMessageId ?? "assistant:unknown",
          ...liveConfirmations.map((item) => item.confirmation.id),
        ].join(":"),
        assistantMessageId,
        liveConfirmations,
        runKey,
        threadRunId,
      });
    },
    searchEnabled,
    selectedByokModels,
    selectedModels,
    setArtifactsRefreshKey,
    setComposerInitialInput,
    setComposerResetKey,
    setMessages,
    setStreamingAssistantSnapshot,
    setWorkfilesRefreshKey,
    streamWithSelectedLlm,
    supersedeInFlightThreadMessageLoads,
    thinkingSettings,
    threadId,
    updateActiveRunIfCurrent,
    updateChatSourceCount,
    updateChatTitle,
    workspaceId,
  });

  const loadThreadMessagesRef = useRef(loadThreadMessages);
  const bootstrappedThreadKeyRef = useRef<string | null>(null);
  const targetThreadMessagesKey = workspaceId
    ? `${workspaceId}:${threadId}`
    : null;
  const currentMessagesTargetRef = useRef(targetThreadMessagesKey);
  currentMessagesTargetRef.current = targetThreadMessagesKey;
  const loadThreadMessagesWithStatus = useCallback(async () => {
    const targetKey = targetThreadMessagesKey;
    await loadThreadMessages();
    if (currentMessagesTargetRef.current !== targetKey) return;
    setLoadedThreadMessagesKey((current) => targetKey ?? current);
  }, [loadThreadMessages, targetThreadMessagesKey]);

  useBrowserLayoutEffect(() => {
    streamThreadActionRef.current = streamThreadAction;
  }, [streamThreadAction]);

  useBrowserLayoutEffect(() => {
    loadThreadMessagesRef.current = loadThreadMessagesWithStatus;
  }, [loadThreadMessagesWithStatus]);

  useBrowserLayoutEffect(() => {
    if (
      !shouldResetThreadLocalState({
        bootstrappedThreadKey: bootstrappedThreadKeyRef.current,
        threadId,
        workspaceId,
      })
    ) {
      return;
    }
    clearEditingState();
    resetVersioningState();
    setStreamingAssistantSnapshot(null);
    setArtifactStatuses(new Map());
    setToolConfirmationInterventionSignal(null);
    toolConfirmationResumeQueueRef.current =
      createToolConfirmationResumeQueueState();
    clearTerminalLocalRunState();
  }, [
    clearEditingState,
    clearTerminalLocalRunState,
    resetVersioningState,
    setStreamingAssistantSnapshot,
    threadId,
    workspaceId,
  ]);

  const firstTurn = useThreadBootstrap({
    userId: currentUserId,
    bootstrappedThreadKeyRef,
    loadThreadMessagesRef,
    persistActiveSourceIds,
    // The skills checked on the new-chat page become this thread's saved
    // choice, the same as a check made here.
    setActiveSkillIds: handleSkillSelectionChange,
    setAvailableModels,
    setBaseSelectedModels,
    setCatalogKindEnabled,
    setComposerOptions,
    setHasSavedThinkingPreference,
    setModelSelectionSources,
    setSearchEnabled,
    setSelectedByokModels,
    setSelectedModels,
    setStreamWithSelectedLlm,
    setThinkingSettings,
    streamThreadAction,
    threadId,
    workspaceId,
  });

  const threadStatus = useMemo(() => {
    if (
      !workspaceId ||
      isWorkspaceHydrating ||
      !hasWorkspaceHydrated ||
      pendingWorkspaceId
    ) {
      return "loading";
    }
    if (
      !chatItem &&
      !unlistedHostOwned.pending &&
      (modelCatalogStatus === "error" ||
        (!isLoadingPrivateChats && !hasMorePrivateChats))
    ) {
      return "error";
    }
    if (
      targetThreadMessagesKey &&
      loadedThreadMessagesKey !== targetThreadMessagesKey
    ) {
      return isStreaming ? "ready" : "loading";
    }
    return "ready";
  }, [
    chatItem,
    hasMorePrivateChats,
    hasWorkspaceHydrated,
    isLoadingPrivateChats,
    isStreaming,
    isWorkspaceHydrating,
    loadedThreadMessagesKey,
    modelCatalogStatus,
    pendingWorkspaceId,
    targetThreadMessagesKey,
    unlistedHostOwned.pending,
    workspaceId,
  ]);
  const isThreadSwitching = Boolean(
    targetThreadMessagesKey &&
    loadedThreadMessagesKey &&
    loadedThreadMessagesKey !== targetThreadMessagesKey,
  );
  const resolvedModelCatalogStatus =
    threadStatus === "error" ||
    (isThreadSwitching && modelCatalogStatus === "loading")
      ? "ready"
      : modelCatalogStatus;

  const chatUiState = useMemo(
    () =>
      resolveChatUiState({
        routeKind: "thread",
        shellStatus: "ready",
        workspaceStatus:
          isWorkspaceHydrating || !hasWorkspaceHydrated || pendingWorkspaceId
            ? "loading"
            : "ready",
        modelCatalogStatus: resolvedModelCatalogStatus,
        threadStatus,
        requestedThreadId: threadId,
        activeThreadId: chatItem?.id ?? null,
        hasWorkspace: Boolean(workspaceId),
        hasThread: Boolean(chatItem),
        hasMessages: messageGroups.length > 0,
        streamingStatus: isStreaming ? "loading" : "ready",
        isWorkspaceShortcutPending:
          dashboardState.workspaceSwitchStatus === "loading",
        isThreadSwitching,
        errorKind: threadStatus === "error" ? "thread" : null,
      }),
    [
      chatItem,
      hasWorkspaceHydrated,
      isStreaming,
      isWorkspaceHydrating,
      isThreadSwitching,
      messageGroups.length,
      pendingWorkspaceId,
      resolvedModelCatalogStatus,
      threadId,
      threadStatus,
      dashboardState.workspaceSwitchStatus,
      workspaceId,
    ],
  );

  // Reconcile any active artifact snapshot missed while this page was closed.
  useEffect(() => {
    if (!workspaceId || pendingArtifactIds.length === 0) {
      return;
    }
    void refreshArtifactStatuses();
    // artifactIds are read from a ref inside refreshArtifactStatuses; keying
    // on the joined ids keeps this to one reconcile per artifact set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingArtifactIds.join("\0"), refreshArtifactStatuses, workspaceId]);

  // A queued send that hit the server's 409 backstop (another client won the
  // free window). Re-queue it at the FIFO front with the SAME idempotency key,
  // bump attempts, and back off so the auto-send effect paces the retry.
  const requeueSendAfterRunActive = useCallback(
    (queued: QueuedSend) => {
      const plan = planQueuedSendRetry({
        queued,
        maxAttempts: QUEUED_SEND_MAX_ATTEMPTS,
      });
      if ("dropped" in plan) {
        toast.error(t("toasts.chatStayedBusy"));
        return;
      }
      // Front-insert so the loser goes next (FIFO fairness).
      pendingSendsRef.current = [plan.requeued, ...pendingSendsRef.current];
      setQueuedSends(pendingSendsRef.current);
      retryBackoffUntilRef.current = Date.now() + QUEUED_SEND_RETRY_BACKOFF_MS;
      window.setTimeout(
        () => setRetryTick((tick) => tick + 1),
        QUEUED_SEND_RETRY_BACKOFF_MS,
      );
    },
    [t],
  );

  const handleSendMessage = useCallback(
    async (
      input: ChatSendInput,
      options?: {
        allowWhileStreaming?: boolean;
        queuedSendId?: string;
        durableRunKey?: string;
        attempts?: number;
      },
    ) => {
      if (!localConversationStatus.ready) {
        toast.error(
          localConversationStatus.message ?? t("toasts.computerUnavailable"),
        );
        return;
      }
      try {
        await synchronizeHubBeforeSend();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : t("toasts.hubUpdating"));
        return;
      }
      // Set only when replaying a queued send: on a 409 re-queue the same item.
      const onRunAlreadyActive =
        options?.durableRunKey && options.queuedSendId
          ? () =>
              requeueSendAfterRunActive({
                id: options.queuedSendId as string,
                input,
                durableRunKey: options.durableRunKey as string,
                attempts: options.attempts ?? 0,
              })
          : undefined;
      const text = input.content.trim();
      const images = input.images ?? [];
      const webPages = input.webPages ?? [];
      if (
        (!text && images.length === 0 && webPages.length === 0) ||
        hasActivelyRunningToolWorkState
      ) {
        return;
      }
      // A run is streaming (ours or another member's) — queue instead of
      // sending now. The auto-send effect drains the FIFO when chatExecutionState
      // returns to idle. `allowWhileStreaming` is the internal replay path.
      if (
        shouldQueueSend({
          chatExecutionState,
          allowWhileStreaming: options?.allowWhileStreaming,
        })
      ) {
        queuedSendIdRef.current += 1;
        const queued: QueuedSend = {
          id: `queued-${queuedSendIdRef.current}`,
          input,
          durableRunKey: createDurableRunKey(),
          attempts: 0,
        };
        pendingSendsRef.current = [...pendingSendsRef.current, queued];
        setQueuedSends(pendingSendsRef.current);
        releaseWebPages(input);
        toast(t("toasts.queuedWillSend"));
        return;
      }
      if (modelCatalogStatus !== "ready") {
        toast.error(
          modelCatalogStatus === "error"
            ? t("modelCatalog.failedToast")
            : t("modelCatalog.loadingToast"),
        );
        return;
      }
      if (!selectedModels.llm?.capabilities) {
        toast.error(t("toasts.modelCapabilitiesNotLoaded"));
        return;
      }

      if (!sourceSelectionReady) {
        toast.error(t("toasts.sourcesLoadingOrSavingWait"));
        return;
      }
      const contextSourceIds = resolveContextSourceIds({
        messages,
        activeSourceIds,
      });
      const mentionedSourceIds = mergeSourceIds(input.mentionedSourceIds);
      const sendSourceIds = mergeSourceIds(contextSourceIds);
      const selectedSkillIds = input.skillIds ?? effectiveActiveSkillIds;
      const selectedMcp =
        input.tools?.mcp ??
        (activeMcpInstallIds.length > 0 || activeMcpToolIds.length > 0
          ? {
              enabled: true,
              installIds: activeMcpInstallIds,
              toolIds: activeMcpToolIds,
            }
          : undefined);
      const tools = selectedMcp
        ? { ...(input.tools ?? {}), mcp: selectedMcp }
        : input.tools;

      // Every precondition passed, so the message goes out from here on.
      releaseWebPages(input);

      if (editingMessageId) {
        const editingAssistantGroup = editingAssistantMessageId
          ? messageGroups.find(
              (group) =>
                group.role === "assistant" &&
                group.versions.some(
                  (version) => version.id === editingAssistantMessageId,
                ),
            )
          : undefined;

        setActiveVersionByGroup((previous) => {
          const next = { ...previous };

          if (editingGroupId) {
            const userGroup = messageGroups.find(
              (group) => group.groupId === editingGroupId,
            );
            const nextUserBranchIndex = userGroup
              ? userGroup.versions.length
              : (editingBranchIndex ?? 0) + 1;

            next[editingGroupId] = Math.max(
              previous[editingGroupId] ?? 0,
              nextUserBranchIndex,
            );
          }

          if (editingAssistantGroup) {
            const nextAssistantBranchIndex =
              editingAssistantGroup.versions.length;
            next[editingAssistantGroup.groupId] = Math.max(
              previous[editingAssistantGroup.groupId] ?? 0,
              nextAssistantBranchIndex,
            );
          }

          return next;
        });

        pendingLatestVersionSelectionRef.current = {
          userGroupId: editingGroupId ?? undefined,
          assistantGroupId: editingAssistantGroup?.groupId,
          turnId: editingAssistantGroup?.turnId,
        };

        const editSourceIds = resolveEditSourceIds({
          activeSourceIds,
          editingMessageId,
          groups: messageGroups,
        });
        const mergedEditSourceIds = mergeSourceIds(editSourceIds);

        await streamThreadAction({
          mode: "edit",
          content: text,
          images,
          // Always sent on edit: an empty list removes the message's pages.
          webPages,
          mentionedSourceIds,
          sourceIds: mergedEditSourceIds,
          sourceSelectionRevision,
          skillIds: selectedSkillIds,
          tools,
          command: input.command,
          invocation: input.invocation,
          searchEnabled,
          userMessageId: editingMessageId,
          assistantMessageId: editingAssistantMessageId,
          durableRunKey: options?.durableRunKey,
          onRunAlreadyActive,
        });
        return;
      }

      await streamThreadAction({
        mode: "send",
        content: text,
        images,
        webPages: input.webPages,
        webPagesKey: input.webPagesKey,
        mentionedSourceIds,
        sourceIds: sendSourceIds,
        sourceSelectionRevision,
        skillIds: selectedSkillIds,
        tools,
        command: input.command,
        invocation: input.invocation,
        searchEnabled,
        durableRunKey: options?.durableRunKey,
        onRunAlreadyActive,
      });
    },
    [
      t,
      editingAssistantMessageId,
      editingBranchIndex,
      editingGroupId,
      editingMessageId,
      chatExecutionState,
      hasActivelyRunningToolWorkState,
      modelCatalogStatus,
      messageGroups,
      messages,
      activeSourceIds,
      sourceSelectionReady,
      sourceSelectionRevision,
      activeMcpInstallIds,
      activeMcpToolIds,
      effectiveActiveSkillIds,
      searchEnabled,
      selectedModels.llm,
      pendingLatestVersionSelectionRef,
      requeueSendAfterRunActive,
      localConversationStatus.ready,
      localConversationStatus.message,
      setActiveVersionByGroup,
      streamThreadAction,
    ],
  );

  // Fire the parked message once the thread returns to idle. Kept in a ref so
  // this effect depends only on the execution state, not on handleSendMessage's
  // identity. `allowWhileStreaming` guards against a re-queue on replay.
  const handleSendMessageRef = useRef(handleSendMessage);
  useEffect(() => {
    handleSendMessageRef.current = handleSendMessage;
  }, [handleSendMessage]);
  useEffect(() => {
    const next = pendingSendsRef.current[0];
    if (
      chatExecutionState === "idle" &&
      localConversationStatus.ready &&
      !localQueuePaused &&
      !hasActivelyRunningToolWorkState &&
      next &&
      Date.now() >= retryBackoffUntilRef.current
    ) {
      const rest = pendingSendsRef.current.slice(1);
      pendingSendsRef.current = rest;
      setQueuedSends(rest);
      void handleSendMessageRef.current(next.input, {
        allowWhileStreaming: true,
        queuedSendId: next.id,
        durableRunKey: next.durableRunKey,
        attempts: next.attempts,
      });
    }
  }, [
    chatExecutionState,
    hasActivelyRunningToolWorkState,
    retryTick,
    localConversationStatus.ready,
    localQueuePaused,
  ]);

  const cancelQueuedSend = useCallback((id: string) => {
    pendingSendsRef.current = pendingSendsRef.current.filter(
      (queued) => queued.id !== id,
    );
    setQueuedSends(pendingSendsRef.current);
  }, []);

  const handleRefreshLatest = useCallback(
    async (input: {
      groupId: string;
      assistantMessageId: string;
      branchIndex: number;
    }) => {
      if (isStreaming) {
        return;
      }

      const assistantGroup = messageGroups.find(
        (group) => group.groupId === input.groupId,
      );
      const nextBranchIndex = assistantGroup
        ? assistantGroup.versions.length
        : input.branchIndex + 1;

      setActiveVersionByGroup((previous) => ({
        ...previous,
        [input.groupId]: Math.max(
          previous[input.groupId] ?? 0,
          nextBranchIndex,
        ),
      }));
      pendingLatestVersionSelectionRef.current = {
        assistantGroupId: input.groupId,
        turnId: assistantGroup?.turnId,
      };

      if (!sourceSelectionReady) {
        toast.error(t("toasts.sourcesLoadingOrSaving"));
        return;
      }
      const refreshSourceIds = resolveRefreshSourceIds({
        activeSourceIds,
        assistantMessageId: input.assistantMessageId,
        groups: messageGroups,
      });
      const refreshUserMessageId = messageGroups
        .flatMap((group) => group.versions)
        .find(
          (version) => version.id === input.assistantMessageId,
        )?.sourceUserMessageId;

      await streamThreadAction({
        mode: "refresh",
        sourceIds: refreshSourceIds,
        sourceSelectionRevision,
        skillIds: effectiveActiveSkillIds,
        searchEnabled,
        assistantMessageId: input.assistantMessageId,
        // Bind the refresh to the user message that produced *this* assistant
        // turn. Without it, streamThreadAction falls back to the latest user
        // message, which mis-targets refreshes of non-latest turns.
        userMessageId: refreshUserMessageId,
      });
    },
    [
      t,
      activeSourceIds,
      sourceSelectionReady,
      sourceSelectionRevision,
      effectiveActiveSkillIds,
      isStreaming,
      messageGroups,
      pendingLatestVersionSelectionRef,
      searchEnabled,
      setActiveVersionByGroup,
      streamThreadAction,
    ],
  );

  const runToolConfirmationResume = useCallback(
    async (input: ToolConfirmationResumeRequest) => {
      await streamThreadAction(buildToolConfirmationResumeStreamInput(input));
    },
    [streamThreadAction],
  );

  const handleResumeToolConfirmation = useCallback(
    async (input: ToolConfirmationResumeRequest) => {
      const next = resolveToolConfirmationResumeRequest({
        isStreaming,
        request: input,
        state: toolConfirmationResumeQueueRef.current,
      });
      toolConfirmationResumeQueueRef.current = next.state;
      if (!next.runnable) {
        return;
      }
      await runToolConfirmationResume(next.runnable);
    },
    [isStreaming, runToolConfirmationResume],
  );

  useEffect(() => {
    const next = flushPendingToolConfirmationResume({
      isStreaming,
      state: toolConfirmationResumeQueueRef.current,
    });
    toolConfirmationResumeQueueRef.current = next.state;
    if (!next.runnable) {
      return;
    }
    void runToolConfirmationResume(next.runnable);
  }, [isStreaming, runToolConfirmationResume]);

  // End on a waiting question: record it unanswered and stop the turn on the
  // server, so it stays ended after a reload (Cancel answers and continues).
  const handleEndQuestions = useCallback(
    async (input: { threadRunId: string; assistantMessageId: string }) => {
      if (!workspaceId) {
        return;
      }
      await contentClient.endThreadQuestions(workspaceId, threadId, input);
    },
    [threadId, workspaceId],
  );

  const handleRestartFromMessage = useCallback(
    (input: {
      groupId: string;
      messageId: string;
      message: string;
      assistantMessageId: string | null;
      branchIndex: number;
    }) => {
      if (editingMessageId === input.messageId) {
        cancelEditing();
        return;
      }

      setEditingMessageId(input.messageId);
      setEditingAssistantMessageId(input.assistantMessageId);
      setEditingGroupId(input.groupId);
      setEditingBranchIndex(input.branchIndex);
      setComposerInitialInput(input.message);
      setComposerInitialCommand(null);
      setComposerResetKey((value) => value + 1);
    },
    [cancelEditing, editingMessageId],
  );

  const handleWorkspaceShortcut = useCallback(
    (targetWorkspaceId: string) => {
      if (targetWorkspaceId === workspaceId) {
        return;
      }

      void switchWorkspace(targetWorkspaceId).then((switched) => {
        if (switched === "switched") {
          router.push("/dashboard/chat");
        }
      });
    },
    [router, switchWorkspace, workspaceId],
  );

  const shortcutPlatform = useDashboardShortcutPlatform();
  const shortcutDefinitions = useMemo<DashboardShortcutDefinition[]>(
    () =>
      workspaces
        .slice(0, DASHBOARD_WORKSPACE_SHORTCUT_LIMIT)
        .map((workspace, index) => ({
          group: t("shortcuts.workspaceGroup"),
          id: `workspace-${workspace.id}`,
          keys: getDashboardWorkspaceShortcutKeys(index, shortcutPlatform),
          onRun: () => handleWorkspaceShortcut(workspace.id),
          title: t("shortcuts.switchToWorkspace", { name: workspace.name }),
        })),
    [handleWorkspaceShortcut, shortcutPlatform, t, workspaces],
  );

  useDashboardShortcuts(shortcutDefinitions);

  return {
    activeAssistantVersion,
    assistantVersionById,
    activeThreadRun,
    // The thread's active run is not known yet (initial lookup in flight): the
    // composer holds a pending Stop instead of offering Send.
    activeRunLookupPending: isActiveRunLookupPending,
    otherUserRunActive,
    presentViewers,
    typingViewers,
    onComposerType: notifyTyping,
    localQueuePaused,
    resumeLocalQueue: () => {
      if (localConversationStatus.ready) setLocalQueuePaused(false);
    },
    queuedSends: queuedSends.map((queued) => ({
      id: queued.id,
      preview: (() => {
        const text = queued.input.content.trim();
        if (text.length > 0) return text;
        const imageCount = queued.input.images?.length ?? 0;
        if (imageCount > 0)
          return t("queue.imagesPreview", { count: imageCount });
        const pageCount = queued.input.webPages?.length ?? 0;
        if (pageCount > 0)
          return t("queue.webPagesPreview", { count: pageCount });
        return t("queue.messagePreview");
      })(),
    })),
    onCancelQueuedSend: cancelQueuedSend,
    chatExecutionState,
    chatUiState,
    activeCitationIndex,
    activeMcpInstallIds,
    activeMcpToolIds,
    activeSkillIds,
    activeConnectorTools,
    activeSourceIds,
    activeVersionByGroup,
    artifactStatuses,
    artifactsRefreshKey,
    availableModels,
    availableSkills,
    hubSkills,
    capabilityCatalog,
    byokCredentials,
    byokModelConfig,
    byokModels,
    byokProviders,
    cancelEditing,
    composerInitialCommand,
    composerInitialInput,
    firstTurn,
    composerResetKey,
    composerOptions,
    disabledToolNames,
    displayedCitations,
    editingGroupId,
    editingMessageId,
    handleActiveVersionChange,
    handleArtifactPreview,
    handleCitationClick,
    handleConnectorsChange,
    handleComposerOptionsChange,
    handleLibrarySourcesLoad,
    handleLibrarySourcesMerge,
    handleMcpSelectionChange,
    handleModelSelect,
    handleRefreshLatest,
    handleEndQuestions,
    handleResumeToolConfirmation,
    handleRestartFromMessage,
    handleSendMessage,
    handleSourceHubCitationOpen,
    handleSourcePreview,
    handleThreadByokSelect,
    handleStopStreaming,
    handleThinkingSettingsChange,
    handleWorkfilePreview,
    hasCachedWorkspaceSources,
    highlightedMessageId,
    initialSourcesForWorkspace,
    isDesktopPanel,
    isLoadingOlderMessages,
    isPersistentLayout,
    isStopping,
    isStreaming,
    librarySources,
    loadAvailableSkills,
    loadOlderThreadMessages,
    loadThreadMessages: loadThreadMessagesWithStatus,
    latestRunFailure,
    loadSourceMentions,
    messageGroups,
    olderMessagesCursor,
    threadUsedBrowser,
    persistActiveSourceIds,
    previewArtifact,
    previewCitation,
    previewSource,
    previewWorkfile,
    searchEnabled,
    modelCatalogStatus,
    selectedByokModels,
    selectedModels,
    selectedSources,
    handleSkillSelectionChange,
    setArtifactsRefreshKey,
    setByokCredentials,
    setByokModelConfig,
    setByokModels,
    setByokProviders,
    setDisabledToolNames,
    setPreviewArtifact,
    setPreviewCitation,
    setPreviewSource,
    setPreviewWorkfile,
    setSearchEnabled,
    setSelectedModels,
    setShortcutsOpen,
    shortcutDefinitions,
    shortcutsOpen,
    scrollToMessage,
    sourcesVisible,
    threadCitations,
    threadId,
    threadTitle,
    isScheduledRun,
    hostOwnedOrigin,
    parentThread,
    threadMemory,
    threadBrowser,
    openParentThread,
    openThreadInNewWindow,
    embedMode,
    subagentPanel,
    subagentChildren,
    openSubagent,
    thinkingSettings,
    toolConfirmationInterventionSignal,
    toggleSourcesVisible,
    workfilesRefreshKey,
    workspaceId,
    workspaceName,
  };
}
