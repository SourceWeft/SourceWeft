"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import { MAX_PINNED_THREADS } from "@sourceweft/contracts";
import type {
  DashboardChatBootstrapCacheHints,
  ListThreadModelCatalogResponse,
  ThreadChatPreferences,
  Workspace,
} from "@sourceweft/contracts";
import { authClient } from "../../../lib/auth-client";
import { trackWorkspaceCreated } from "../../../lib/analytics-events";
import {
  ensureDashboardWorkspace,
  loadDashboardChatBootstrap,
} from "../../../lib/dashboard-workspace-bootstrap";
import {
  getLastDashboardTeamId,
  setStoredDashboardWorkspaceId,
} from "../../../lib/dashboard-workspace-context";
import { contentClient, workspaceClient } from "../../../lib/sdk";
import { retryOnceOnServiceUnavailable } from "./dashboard-chat-request-retry";
import {
  resolveWorkspaceSwitchTransition,
  type WorkspaceSwitchResult,
  type WorkspaceSwitchStatus,
  type WorkspaceSwitchTransitionState,
} from "./dashboard-chat-transitions";
import {
  delegatedChildChatIds,
  findChatItem,
  insertChatByActivity,
  insertChildChatItem,
  mapChatItems,
  mapThreadToChatItem,
  mergePinnedChats,
  removeChatItem,
} from "./dashboard-chat-items";
import { subscribeDashboardChatChildRefresh } from "./dashboard-chat-children-refresh";
import { isSharedChat, type ChatItem } from "./dashboard-chat-types";
import { isHostOwnedChat } from "./host-owned-chat";

type ThreadModelSettingsInput = {
  llmProfileAlias?: string | null;
  imageProfileAlias?: string | null;
  visionProfileAlias?: string | null;
};

type ViewMode = "thread" | "new";
const THREADS_PAGE_SIZE = 20;
const EMPTY_IDS: string[] = [];
const DEFAULT_THREAD_CHAT_PREFERENCES: ThreadChatPreferences = {
  thinking: { mode: "auto", effort: "medium" },
  webAccess: true,
  composerOptions: {},
};

export type DashboardChatState = {
  workTarget: import("@sourceweft/contracts").ThreadExecutionTarget | null;
  setWorkTarget: (
    target: import("@sourceweft/contracts").ThreadExecutionTarget | null,
  ) => void;
  mode: ViewMode;
  sourcesVisible: boolean;
  organizationId: string | null;
  organizationName: string;
  workspaceId: string | null;
  workspaceName: string;
  workspaces: Array<{ id: string; name: string }>;
  /**
   * The full workspace records the last bootstrap loaded for
   * `organizationId`. Not updated by later changes, so check them against
   * `workspaces` before use.
   */
  workspaceRecords: Workspace[];
  activeChatId: string;
  threadTitle: string;
  sharedChats: ChatItem[];
  privateChats: ChatItem[];
  archivedChats: ChatItem[];
  /**
   * The viewer's pinned chats, newest pin first. Pinned chats stay in their
   * private/shared list; the sidebar shows them in its Pinned section.
   */
  pinnedChatIds: string[];
  hasMoreArchivedChats: boolean;
  isLoadingArchivedChats: boolean;
  hasMorePrivateChats: boolean;
  isLoadingPrivateChats: boolean;
  isWorkspaceHydrating: boolean;
  hasWorkspaceHydrated: boolean;
  pendingWorkspaceId: string | null;
  workspaceSwitchStatus: WorkspaceSwitchStatus;
  lastChatTransitionError: string | null;
  bootstrapModelCatalog: ListThreadModelCatalogResponse | null;
  bootstrapCacheHints: DashboardChatBootstrapCacheHints | null;
  initialChatPreferences: ThreadChatPreferences;
  rememberChatPreferences: (preferences: ThreadChatPreferences) => void;
  consumeBootstrapModelCatalog: (
    workspaceId: string,
  ) => ListThreadModelCatalogResponse | null;
  toggleSourcesVisible: () => void;
  setWorkspaceName: (workspaceName: string) => void;
  createWorkspace: (
    name?: string,
  ) => Promise<{ id: string; name: string } | null>;
  renameWorkspace: (
    workspaceId: string,
    name: string,
  ) => Promise<{ id: string; name: string } | null>;
  switchWorkspace: (
    workspaceId: string,
    workspaceName?: string,
  ) => Promise<WorkspaceSwitchResult>;
  loadMorePrivateChats: () => Promise<void>;
  /** Loads the first page of archived chats once per workspace. */
  loadArchivedChats: () => Promise<void>;
  loadMoreArchivedChats: () => Promise<void>;
  startNewChat: () => void;
  createChat: (input?: {
    title?: string;
    modelSettings?: ThreadModelSettingsInput;
    chatPreferences?: ThreadChatPreferences;
    /** Start the thread with a persona (built-in slug such as "explore"). */
    personaId?: string | null;
    /** Nest the new thread one level under an existing chat. */
    parentThreadId?: string | null;
  }) => Promise<{ id: string; title: string } | null>;
  adoptChat: (thread: {
    id: string;
    title: string;
    chatPreferences?: ThreadChatPreferences;
    sourceCount?: number | null;
    updatedAt?: string | null;
    visibility?: ChatItem["visibility"] | null;
    parentThreadId?: string | null;
    personaId?: string | null;
  }) => void;
  updateChatTitle: (id: string, title: string) => void;
  updateChatSourceCount: (id: string, sourceCount: number) => void;
  refreshChatThread: (id: string) => Promise<{ title: string } | null>;
  openChat: (id: string, title: string) => void;
  archiveChat: (id: string) => Promise<void>;
  unarchiveChat: (id: string) => Promise<void>;
  renameChat: (id: string, title: string) => Promise<void>;
  pinChat: (id: string) => Promise<void>;
  unpinChat: (id: string) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;
  setChatVisibility: (
    id: string,
    visibility: "private" | "workspace",
  ) => Promise<void>;
  /**
   * Turns a chat's long-term memory on or off. The single shared action behind
   * the sidebar menu, the sidebar search results and the chat header: it holds
   * one write in flight per thread and records the value in `memoryOverrides`,
   * so every surface reads the same value and a toggle can never race or roll
   * back out of order. Resolves `true` when it wrote, `false` when the in-flight
   * guard skipped it, and rejects (after rolling back) on a server error.
   */
  setThreadMemoryEnabled: (id: string, enabled: boolean) => Promise<boolean>;
  /**
   * The in-flight memory value for a thread whose toggle is still being written,
   * by thread id. Every surface displays
   * `memoryOverrides[id] ?? item.memoryEnabled ?? true`, so a toggle shows on all
   * surfaces at once; the entry is removed as soon as the write settles, so it
   * never masks a value changed later on the server or another device.
   */
  memoryOverrides: Record<string, boolean>;
  clearPrivateChats: () => Promise<void>;
  clearArchivedChats: () => Promise<void>;
};

const DashboardChatStateContext = createContext<DashboardChatState | null>(
  null,
);

/**
 * Splits a page of threads into the sidebar's two buckets. Private threads are
 * the author's own; the shared bucket is every workspace-visible thread, which
 * is what a teammate joining the workspace sees of the shared work.
 */
function partitionChatsByVisibility(items: ChatItem[]) {
  const shared: ChatItem[] = [];
  const privateItems: ChatItem[] = [];
  for (const item of items) {
    (isSharedChat(item) ? shared : privateItems).push(item);
  }
  return { shared, private: privateItems };
}

function parseOrganizationMetadata(metadata: unknown) {
  if (!metadata) return {};
  if (typeof metadata === "object") return metadata as Record<string, unknown>;
  if (typeof metadata !== "string") return {};

  try {
    let parsed: unknown = JSON.parse(metadata);
    if (typeof parsed === "string") {
      parsed = JSON.parse(parsed);
    }

    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function isPersonalOrganization(org: { metadata?: unknown }) {
  const metadata = parseOrganizationMetadata(org.metadata);
  const sourceweft = metadata.sourceweft;

  return (
    sourceweft &&
    typeof sourceweft === "object" &&
    "kind" in sourceweft &&
    sourceweft.kind === "personal"
  );
}

export function DashboardChatStateProvider({
  children,
}: {
  children: ReactNode;
}) {
  const t = useTranslations("dashboardChat");
  const { data: activeOrg } = authClient.useActiveOrganization();
  const { data: orgs } = authClient.useListOrganizations();

  const [mode, setMode] = useState<ViewMode>("new");
  const [sourcesVisible, setSourcesVisible] = useState(true);
  const [panelPreferenceLoaded, setPanelPreferenceLoaded] = useState(false);
  useEffect(() => {
    try {
      setSourcesVisible(
        localStorage.getItem("sourceweft:hub-expanded") !== "false",
      );
    } catch {
      /* Optional local layout preference. */
    }
    setPanelPreferenceLoaded(true);
  }, []);
  useEffect(() => {
    if (!panelPreferenceLoaded) return;
    try {
      localStorage.setItem("sourceweft:hub-expanded", String(sourcesVisible));
    } catch {
      /* The current session still retains the preference. */
    }
  }, [sourcesVisible, panelPreferenceLoaded]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [workspaceName, setWorkspaceName] = useState(t("workspaceFallback"));
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [organizationName, setOrganizationName] = useState("SourceWeft");
  const [workspaces, setWorkspaces] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [workspaceRecords, setWorkspaceRecords] = useState<Workspace[]>([]);

  const [workTarget, setWorkTarget] = useState<
    import("@sourceweft/contracts").ThreadExecutionTarget | null
  >(null);
  const [sharedChats, setSharedChats] = useState<ChatItem[]>([]);
  const [privateChats, setPrivateChats] = useState<ChatItem[]>([]);
  // Keyed by workspace so a pin list is never shown for another workspace.
  const [pinnedState, setPinnedState] = useState<{
    workspaceId: string | null;
    ids: string[];
  }>({ workspaceId: null, ids: [] });
  const [archivedChats, setArchivedChats] = useState<ChatItem[]>([]);
  // The workspace whose archived chats are loaded. They are fetched the first
  // time the archived list is opened, and again after a workspace change.
  const [archivedChatsWorkspaceId, setArchivedChatsWorkspaceId] = useState<
    string | null
  >(null);
  const [archivedChatsCursor, setArchivedChatsCursor] = useState<string | null>(
    null,
  );
  const [isLoadingArchivedChats, setIsLoadingArchivedChats] = useState(false);
  const [privateChatsCursor, setPrivateChatsCursor] = useState<string | null>(
    null,
  );
  const [hasMorePrivateChats, setHasMorePrivateChats] = useState(false);
  const [isLoadingPrivateChats, setIsLoadingPrivateChats] = useState(false);
  const [isWorkspaceHydrating, setIsWorkspaceHydrating] = useState(true);
  const [hasWorkspaceHydrated, setHasWorkspaceHydrated] = useState(false);
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<string | null>(
    null,
  );
  const [workspaceSwitchStatus, setWorkspaceSwitchStatus] =
    useState<WorkspaceSwitchStatus>("idle");
  const [lastChatTransitionError, setLastChatTransitionError] = useState<
    string | null
  >(null);
  const [bootstrapModelCatalog, setBootstrapModelCatalog] =
    useState<ListThreadModelCatalogResponse | null>(null);
  const [bootstrapCacheHints, setBootstrapCacheHints] =
    useState<DashboardChatBootstrapCacheHints | null>(null);
  const [initialChatPreferences, setInitialChatPreferences] =
    useState<ThreadChatPreferences>(DEFAULT_THREAD_CHAT_PREFERENCES);
  const bootstrapModelCatalogWorkspaceRef = useRef<string | null>(null);

  const rememberChatPreferences = useCallback(
    (preferences: ThreadChatPreferences) => {
      setInitialChatPreferences(preferences);
    },
    [],
  );

  const [activeChatId, setActiveChatId] = useState("");
  const [threadTitle, setThreadTitle] = useState(t("newChat.title"));
  const activeOrganizationRef = useRef<string | null>(null);
  const hydrateGenerationRef = useRef(0);
  const workspaceSwitchGenerationRef = useRef(0);
  const toggleSourcesVisible = useCallback(() => {
    setSourcesVisible((value) => !value);
  }, []);
  const consumeBootstrapModelCatalog = useCallback(
    (targetWorkspaceId: string) => {
      if (bootstrapModelCatalogWorkspaceRef.current !== targetWorkspaceId) {
        return null;
      }

      const catalog = bootstrapModelCatalog;
      bootstrapModelCatalogWorkspaceRef.current = null;
      setBootstrapModelCatalog(null);
      return catalog;
    },
    [bootstrapModelCatalog],
  );

  // One paginated stream of everything the caller may see, split into the two
  // sidebar buckets. Both share the cursor: "load more" advances the combined
  // stream and appends to whichever bucket each thread belongs to.
  const fetchChatsPage = useCallback(
    async (targetWorkspaceId: string, cursor?: string | null) => {
      // The main list leaves pinned chats out, so the first page also loads
      // them. Pins are a convenience: failing to load them keeps the list.
      const [threads, pinned] = await Promise.all([
        retryOnceOnServiceUnavailable(() =>
          contentClient.listThreads(targetWorkspaceId, {
            cursor: cursor ?? undefined,
            limit: THREADS_PAGE_SIZE,
          }),
        ),
        cursor
          ? Promise.resolve(null)
          : contentClient
              .listThreads(targetWorkspaceId, {
                pinned: true,
                limit: MAX_PINNED_THREADS,
              })
              .catch(() => null),
      ]);

      const items = mergePinnedChats(
        threads.items.map(mapThreadToChatItem),
        pinned?.items.map(mapThreadToChatItem) ?? [],
      );
      return {
        ...partitionChatsByVisibility(items),
        nextCursor: threads.nextCursor,
        // Only the first page carries pins; callers apply them once they know
        // the response is still for the workspace on screen.
        pinnedIds: cursor ? null : (pinned?.items.map((item) => item.id) ?? []),
      };
    },
    [],
  );

  const hydrateWorkspace = useCallback(
    async (targetOrganizationId: string, generation: number) => {
      const isCurrent = () => hydrateGenerationRef.current === generation;
      const { active, items: resolvedItems } =
        await ensureDashboardWorkspace(targetOrganizationId);
      if (!isCurrent()) {
        return;
      }

      if (!active) {
        setWorkspaces([]);
        setWorkspaceRecords([]);
        setWorkspaceId(null);
        setWorkspaceName(t("workspaceFallback"));
        setPrivateChats([]);
        setSharedChats([]);
        setPrivateChatsCursor(null);
        setHasMorePrivateChats(false);
        setIsLoadingPrivateChats(false);
        setHasWorkspaceHydrated(true);
        setIsWorkspaceHydrating(false);
        return;
      }

      setWorkspaces(
        resolvedItems.map((item) => ({ id: item.id, name: item.name })),
      );
      setWorkspaceRecords(resolvedItems);
      setWorkspaceId(active.id);
      setWorkspaceName(active.name);
      setStoredDashboardWorkspaceId(targetOrganizationId, active.id);

      setIsLoadingPrivateChats(true);
      setPrivateChats([]);
      setSharedChats([]);
      setPrivateChatsCursor(null);
      setHasMorePrivateChats(false);

      try {
        const threads = await fetchChatsPage(active.id);
        if (!isCurrent()) {
          return;
        }
        setPrivateChats(threads.private);
        setSharedChats(threads.shared);
        setPinnedState({
          workspaceId: active.id,
          ids: threads.pinnedIds ?? [],
        });
        setPrivateChatsCursor(threads.nextCursor);
        setHasMorePrivateChats(Boolean(threads.nextCursor));
      } finally {
        if (isCurrent()) {
          setIsLoadingPrivateChats(false);
          setHasWorkspaceHydrated(true);
          setIsWorkspaceHydrating(false);
        }
      }
    },
    [fetchChatsPage, t],
  );

  // The session's organizations, for code that runs after an await.
  const sessionRef = useRef({ activeOrg, orgs });
  useEffect(() => {
    sessionRef.current = { activeOrg, orgs };
  });
  const sessionOrganizationId = activeOrg?.id ?? null;
  // The organization the latest bootstrap is for: null while it is in flight
  // without a known organization, then the one it resolved to.
  const bootstrapTargetRef = useRef<{
    organizationId: string | null;
    settled: boolean;
  } | null>(null);
  // Bumped when a finished bootstrap turns out to be for another organization
  // than the session's, so the effect below runs again.
  const [bootstrapRetry, setBootstrapRetry] = useState(0);

  useEffect(
    () => () => {
      // Unmounting supersedes any bootstrap still in flight, and a remount
      // (React's dev double mount included) starts from scratch.
      hydrateGenerationRef.current += 1;
      bootstrapTargetRef.current = null;
    },
    [],
  );

  useEffect(() => {
    // The session's organization loads after the first bootstrap has gone
    // out, and usually names the organization that bootstrap is already
    // fetching. Bootstrap again only when it names a different one.
    // A bootstrap in flight for an organization not known yet is checked
    // against the session when it finishes (see settle()).
    const target = bootstrapTargetRef.current;
    if (
      target &&
      (sessionOrganizationId === null ||
        sessionOrganizationId === target.organizationId ||
        (!target.settled && target.organizationId === null))
    ) {
      return;
    }

    const generation = ++hydrateGenerationRef.current;
    const isCurrent = () => hydrateGenerationRef.current === generation;
    const { activeOrg, orgs } = sessionRef.current;
    // The session's organization is often not loaded yet on a cold start;
    // the team used last in this browser is then the best guess. Without
    // either, the server uses the personal one.
    const organizationIdHint =
      activeOrg?.id ??
      getLastDashboardTeamId() ??
      (orgs ?? []).find(isPersonalOrganization)?.id ??
      null;
    bootstrapTargetRef.current = {
      organizationId: activeOrg?.id ?? null,
      settled: false,
    };
    setIsWorkspaceHydrating(true);

    function settle(resolvedOrganizationId: string | null) {
      bootstrapTargetRef.current = {
        organizationId: resolvedOrganizationId,
        settled: true,
      };
      const sessionOrganization = sessionRef.current.activeOrg?.id ?? null;
      if (
        sessionOrganization !== null &&
        sessionOrganization !== resolvedOrganizationId
      ) {
        setBootstrapRetry((count) => count + 1);
      }
    }

    function resetForOrganizationChange(resolvedOrganizationId: string) {
      const organizationChanged =
        activeOrganizationRef.current !== resolvedOrganizationId;
      activeOrganizationRef.current = resolvedOrganizationId;

      if (organizationChanged) {
        setWorkspaceId(null);
        setWorkspaceName(t("workspaceFallback"));
        setWorkspaces([]);
        setWorkspaceRecords([]);
        setPrivateChats([]);
        setPrivateChatsCursor(null);
        setHasMorePrivateChats(false);
        setSharedChats([]);
        setArchivedChats([]);
        setActiveChatId("");
        setThreadTitle(t("newChat.title"));
        setMode("new");
        setPendingWorkspaceId(null);
        setWorkspaceSwitchStatus("idle");
        setLastChatTransitionError(null);
        setBootstrapModelCatalog(null);
        setBootstrapCacheHints(null);
        setInitialChatPreferences(DEFAULT_THREAD_CHAT_PREFERENCES);
        bootstrapModelCatalogWorkspaceRef.current = null;
        setIsLoadingPrivateChats(true);
        setHasWorkspaceHydrated(false);
      }
    }

    async function bootstrap() {
      let shouldUseFallback = false;

      try {
        const result = await loadDashboardChatBootstrap({
          organizationIdHint,
          isSuperseded: () => !isCurrent(),
        });
        if (!isCurrent()) {
          return;
        }

        resetForOrganizationChange(result.activeOrganizationId);
        setOrganizationId(result.activeOrganizationId);
        setOrganizationName(result.activeOrganizationName);
        setWorkspaces(
          result.workspaces.map((item) => ({ id: item.id, name: item.name })),
        );
        setWorkspaceRecords(result.workspaces);
        setWorkspaceId(result.activeWorkspace.id);
        setWorkspaceName(result.activeWorkspace.name);
        setStoredDashboardWorkspaceId(
          result.activeOrganizationId,
          result.activeWorkspace.id,
        );
        const pinnedChats = result.pinnedChats?.items ?? [];
        setPinnedState({
          workspaceId: result.activeWorkspace.id,
          ids: pinnedChats.map((item) => item.id),
        });
        const bootstrapChats = partitionChatsByVisibility(
          mergePinnedChats(
            result.privateChats.items.map(mapThreadToChatItem),
            pinnedChats.map(mapThreadToChatItem),
          ),
        );
        setPrivateChats(bootstrapChats.private);
        setSharedChats(bootstrapChats.shared);
        setPrivateChatsCursor(result.privateChats.nextCursor);
        setHasMorePrivateChats(Boolean(result.privateChats.nextCursor));
        setBootstrapModelCatalog(result.modelCatalog);
        setBootstrapCacheHints(result.cacheHints);
        setInitialChatPreferences(result.initialChatPreferences);
        bootstrapModelCatalogWorkspaceRef.current = result.modelCatalog
          ? result.activeWorkspace.id
          : null;
        setIsLoadingPrivateChats(false);
        setHasWorkspaceHydrated(true);
        setIsWorkspaceHydrating(false);
        settle(result.activeOrganizationId);
        return;
      } catch {
        shouldUseFallback = true;
      }

      if (!shouldUseFallback || !isCurrent()) {
        if (isCurrent()) {
          setHasWorkspaceHydrated(true);
          setIsWorkspaceHydrating(false);
          settle(null);
        }
        return;
      }

      try {
        const current = await workspaceClient.getCurrentContext();
        const orgList = (orgs ?? []) as Array<{
          id: string;
          name?: string;
          metadata?: unknown;
        }>;
        const personalOrg = orgList.find(isPersonalOrganization);
        const resolvedOrganizationId =
          activeOrg?.id ??
          current.activeOrganizationId ??
          personalOrg?.id ??
          null;
        const resolvedOrganizationName =
          activeOrg?.name ??
          orgList.find((org) => org.id === resolvedOrganizationId)?.name ??
          "SourceWeft";

        if (!isCurrent()) {
          return;
        }

        if (!resolvedOrganizationId) {
          setHasWorkspaceHydrated(true);
          setIsWorkspaceHydrating(false);
          settle(null);
          return;
        }

        resetForOrganizationChange(resolvedOrganizationId);
        setOrganizationId(resolvedOrganizationId);
        setOrganizationName(resolvedOrganizationName);
        // Known now; a session organization that arrives naming it needs no
        // second bootstrap.
        bootstrapTargetRef.current = {
          organizationId: resolvedOrganizationId,
          settled: false,
        };

        if (!activeOrg?.id) {
          try {
            await authClient.organization.setActive({
              organizationId: resolvedOrganizationId,
            });
          } catch {
            // keep bootstrapping even if active organization sync fails
          }
        }

        if (isCurrent()) {
          await hydrateWorkspace(resolvedOrganizationId, generation);
          if (isCurrent()) {
            settle(resolvedOrganizationId);
          }
        }
      } catch {
        // keep UI usable; sidebar still renders local state
        if (isCurrent()) {
          setIsLoadingPrivateChats(false);
          setHasWorkspaceHydrated(true);
          setIsWorkspaceHydrating(false);
          settle(null);
        }
      }
    }

    void bootstrap();
    // hydrateWorkspace and t are listed for completeness: when only they
    // change, the check above returns early.
  }, [bootstrapRetry, hydrateWorkspace, sessionOrganizationId, t]);

  // A renamed team shows its new name without a second bootstrap.
  useEffect(() => {
    if (activeOrg?.id && activeOrg.id === organizationId && activeOrg.name) {
      setOrganizationName(activeOrg.name);
    }
  }, [activeOrg?.id, activeOrg?.name, organizationId]);

  const createWorkspace = useCallback(
    async (name?: string) => {
      if (!organizationId) {
        return null;
      }

      const safeName =
        name?.trim() ||
        t("defaultWorkspaceName", { number: workspaces.length + 1 });
      const workspace = await workspaceClient.createWorkspace(organizationId, {
        name: safeName,
      });
      trackWorkspaceCreated();
      const nextWorkspace = { id: workspace.id, name: workspace.name };

      setWorkspaces((value) => [...value, nextWorkspace]);
      setWorkspaceId(nextWorkspace.id);
      setWorkspaceName(nextWorkspace.name);
      setStoredDashboardWorkspaceId(organizationId, nextWorkspace.id);
      setBootstrapModelCatalog(null);
      setBootstrapCacheHints(null);
      bootstrapModelCatalogWorkspaceRef.current = null;
      setPendingWorkspaceId(null);
      setWorkspaceSwitchStatus("idle");
      setLastChatTransitionError(null);
      // A fresh workspace has no threads at all — clear BOTH buckets. Leaving
      // sharedChats behind kept the previous workspace's shared threads on
      // screen inside the new workspace.
      setPrivateChats([]);
      setSharedChats([]);
      setPrivateChatsCursor(null);
      setHasMorePrivateChats(false);
      setMode("new");
      setActiveChatId("");
      setThreadTitle(t("newChat.title"));
      setInitialChatPreferences(DEFAULT_THREAD_CHAT_PREFERENCES);

      try {
        await workspaceClient.setWorkspaceContext(nextWorkspace.id);
      } catch {
        // context persistence is best-effort for now
      }

      return nextWorkspace;
    },
    [organizationId, t, workspaces.length],
  );

  const renameWorkspace = useCallback(
    async (targetWorkspaceId: string, name: string) => {
      const safeName = name.trim();
      if (!safeName) {
        return null;
      }

      const workspace = await workspaceClient.updateWorkspace(
        targetWorkspaceId,
        {
          name: safeName,
        },
      );
      const renamedWorkspace = { id: workspace.id, name: workspace.name };

      setWorkspaces((value) =>
        value.map((item) =>
          item.id === renamedWorkspace.id ? renamedWorkspace : item,
        ),
      );
      setWorkspaceName((value) =>
        workspaceId === renamedWorkspace.id ? renamedWorkspace.name : value,
      );

      return renamedWorkspace;
    },
    [workspaceId],
  );

  const switchWorkspace = useCallback(
    async (
      nextWorkspaceId: string,
      nextWorkspaceName?: string,
    ): Promise<WorkspaceSwitchResult> => {
      const target =
        workspaces.find((item) => item.id === nextWorkspaceId) ??
        (nextWorkspaceName
          ? { id: nextWorkspaceId, name: nextWorkspaceName }
          : null);
      if (!target) {
        return "failed";
      }

      const generation = ++workspaceSwitchGenerationRef.current;
      const isCurrent = () =>
        workspaceSwitchGenerationRef.current === generation;

      const currentTransition = {
        mode,
        activeChatId,
        threadTitle,
        pendingWorkspaceId,
        workspaceSwitchStatus,
        lastChatTransitionError,
      } satisfies WorkspaceSwitchTransitionState;
      const applyTransition = (transition: WorkspaceSwitchTransitionState) => {
        setMode(transition.mode);
        setActiveChatId(transition.activeChatId);
        setThreadTitle(transition.threadTitle);
        setPendingWorkspaceId(transition.pendingWorkspaceId);
        setWorkspaceSwitchStatus(transition.workspaceSwitchStatus);
        setLastChatTransitionError(transition.lastChatTransitionError);
      };

      setWorkspaces((value) =>
        value.some((item) => item.id === target.id)
          ? value
          : [...value, target],
      );
      applyTransition(
        resolveWorkspaceSwitchTransition(currentTransition, {
          type: "start",
          targetWorkspaceId: target.id,
        }),
      );
      setBootstrapModelCatalog(null);
      bootstrapModelCatalogWorkspaceRef.current = null;
      setIsLoadingPrivateChats(true);

      try {
        await workspaceClient.setWorkspaceContext(target.id);
      } catch {
        // ignore set-context failures; listing threads can still work
      }

      try {
        const [threads, preferences] = await Promise.all([
          fetchChatsPage(target.id),
          retryOnceOnServiceUnavailable(() =>
            contentClient.getInitialChatPreferences(target.id),
          ),
        ]);
        if (!isCurrent()) {
          return "superseded";
        }

        setWorkspaceId(target.id);
        setWorkspaceName(target.name);
        setStoredDashboardWorkspaceId(organizationId, target.id);
        setPrivateChats(threads.private);
        setSharedChats(threads.shared);
        setPinnedState({
          workspaceId: target.id,
          ids: threads.pinnedIds ?? [],
        });
        setPrivateChatsCursor(threads.nextCursor);
        setHasMorePrivateChats(Boolean(threads.nextCursor));
        setInitialChatPreferences(preferences.initialChatPreferences);
        applyTransition(
          resolveWorkspaceSwitchTransition(currentTransition, {
            type: "success",
          }),
        );
        return "switched";
      } catch (error) {
        if (!isCurrent()) {
          return "superseded";
        }

        applyTransition(
          resolveWorkspaceSwitchTransition(currentTransition, {
            type: "failure",
            errorMessage:
              error instanceof Error
                ? error.message
                : t("switchWorkspaceFailed"),
          }),
        );
        return "failed";
      } finally {
        if (isCurrent()) {
          setIsLoadingPrivateChats(false);
        }
      }
    },
    [
      activeChatId,
      fetchChatsPage,
      lastChatTransitionError,
      mode,
      organizationId,
      pendingWorkspaceId,
      t,
      threadTitle,
      workspaceSwitchStatus,
      workspaces,
    ],
  );

  const loadMorePrivateChats = useCallback(async () => {
    if (!workspaceId || !privateChatsCursor || isLoadingPrivateChats) {
      return;
    }

    setIsLoadingPrivateChats(true);

    try {
      const threads = await fetchChatsPage(workspaceId, privateChatsCursor);
      const appendUnique = (next: ChatItem[]) => (value: ChatItem[]) => {
        const existing = new Set(value.map((item) => item.id));
        return [...value, ...next.filter((item) => !existing.has(item.id))];
      };
      setPrivateChats(appendUnique(threads.private));
      setSharedChats(appendUnique(threads.shared));
      setPrivateChatsCursor(threads.nextCursor);
      setHasMorePrivateChats(Boolean(threads.nextCursor));
    } finally {
      setIsLoadingPrivateChats(false);
    }
  }, [workspaceId, privateChatsCursor, isLoadingPrivateChats, fetchChatsPage]);

  const startNewChat = useCallback(() => {
    setActiveChatId("");
    setMode("new");
    setThreadTitle(t("newChat.title"));
  }, [t]);

  const openChat = useCallback((id: string, title: string) => {
    setMode("thread");
    setActiveChatId(id);
    setThreadTitle(title);
  }, []);

  const updateChatSourceCount = useCallback(
    (id: string, sourceCount: number) => {
      const bump = (item: ChatItem) =>
        item.id === id
          ? { ...item, sourceCount: Math.max(item.sourceCount, sourceCount) }
          : item;
      setPrivateChats((value) => mapChatItems(value, bump));
      setSharedChats((value) => mapChatItems(value, bump));
    },
    [],
  );

  const updateChatTitle = useCallback(
    (id: string, title: string) => {
      const safeTitle = title.trim();
      if (!safeTitle) return;

      // Title is metadata, not conversation activity — keep updatedAt (the
      // sort/"Xs ago" key) untouched so a title landing doesn't jump the chat
      // to the top or reset its relative time.
      const updateItem = (item: ChatItem) =>
        item.id === id ? { ...item, title: safeTitle } : item;

      setPrivateChats((value) => mapChatItems(value, updateItem));
      setSharedChats((value) => mapChatItems(value, updateItem));
      setArchivedChats((value) => mapChatItems(value, updateItem));
      setThreadTitle((value) => (activeChatId === id ? safeTitle : value));
    },
    [activeChatId],
  );

  // While a memory write is in flight its target value is held here, so every
  // surface (the sidebar menu, the sidebar search results and the chat header)
  // shows it at once — including a search row built from a stale snapshot or a
  // chat in no loaded list. The override is dropped the moment the write
  // settles: on success once the confirmed value has been written into the
  // shared lists (and the sidebar patches its own search results), on failure
  // outright. So it never masks a value changed later on the server or another
  // device; a reload, refresh or new search answer simply wins.
  const [memoryOverrides, setMemoryOverrides] = useState<
    Record<string, boolean>
  >({});
  const memoryOverridesRef = useRef(memoryOverrides);
  // One write in flight per thread, shared across surfaces, so overlapping
  // toggles cannot race.
  const memoryWriteInFlight = useRef<Set<string>>(new Set());
  const setThreadMemoryEnabled = useCallback(
    async (id: string, enabled: boolean): Promise<boolean> => {
      if (!workspaceId) return false;
      // A call the guard skips reports false, so its caller does not toast
      // success for work it did not do.
      if (memoryWriteInFlight.current.has(id)) return false;
      memoryWriteInFlight.current.add(id);

      const setOverride = (value: boolean | undefined) => {
        const next = { ...memoryOverridesRef.current };
        if (value === undefined) delete next[id];
        else next[id] = value;
        memoryOverridesRef.current = next;
        setMemoryOverrides(next);
      };

      setOverride(enabled);
      try {
        await contentClient.setThreadMemory(workspaceId, id, enabled);
        // Confirmed: write the value into the shared lists, then drop the
        // override so a later server value is never masked.
        const updateItem = (item: ChatItem) =>
          item.id === id ? { ...item, memoryEnabled: enabled } : item;
        setPrivateChats((value) => mapChatItems(value, updateItem));
        setSharedChats((value) => mapChatItems(value, updateItem));
        setArchivedChats((value) => mapChatItems(value, updateItem));
        setOverride(undefined);
        return true;
      } catch (error) {
        // Drop the override; the list / snapshot value, untouched in flight, is
        // restored, and nothing is pinned.
        setOverride(undefined);
        throw error;
      } finally {
        memoryWriteInFlight.current.delete(id);
      }
    },
    [workspaceId],
  );

  const refreshChatThread = useCallback(
    async (id: string) => {
      if (!workspaceId) {
        return null;
      }

      const result = await contentClient.getThread(workspaceId, id);
      // A single-thread response carries no `children`, so the spread keeps
      // whatever the list item already nests.
      const nextItem = mapThreadToChatItem(result.thread);
      const updateItem = (item: ChatItem) =>
        item.id === id ? { ...item, ...nextItem } : item;

      setPrivateChats((value) => mapChatItems(value, updateItem));
      setSharedChats((value) => mapChatItems(value, updateItem));
      setArchivedChats((value) => mapChatItems(value, updateItem));
      setThreadTitle((value) => (activeChatId === id ? nextItem.title : value));

      return { title: nextItem.title };
    },
    [activeChatId, workspaceId],
  );

  // A running turn projects each `task` delegate into a child thread; fetch
  // the child as it lands and nest it under its parent wherever that is
  // listed. Re-dispatches replace the earlier copy, so this is idempotent.
  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    return subscribeDashboardChatChildRefresh((detail) => {
      const childThreadId = detail?.childThreadId;
      if (!childThreadId) {
        return;
      }
      void contentClient
        .getThread(workspaceId, childThreadId)
        .then((result) => {
          const item = mapThreadToChatItem(result.thread);
          if (!item.parentThreadId) {
            return;
          }
          setPrivateChats((value) => insertChildChatItem(value, item) ?? value);
          setSharedChats((value) => insertChildChatItem(value, item) ?? value);
          setArchivedChats(
            (value) => insertChildChatItem(value, item) ?? value,
          );
        })
        .catch(() => {
          // The list refreshes on the next load; a missed nudge is harmless.
        });
    });
  }, [workspaceId]);

  const createChat = useCallback(
    async (input?: {
      title?: string;
      modelSettings?: ThreadModelSettingsInput;
      chatPreferences?: ThreadChatPreferences;
      personaId?: string | null;
      parentThreadId?: string | null;
    }): Promise<{ id: string; title: string } | null> => {
      if (!workspaceId) return null;

      const trimmedTitle = input?.title?.trim();
      // A persona-owned thread is titled after the persona by the server; an
      // ordinary chat keeps the "New chat" placeholder until it is titled.
      const safeTitle =
        trimmedTitle || (input?.personaId ? undefined : t("newChat.title"));

      try {
        const result = await contentClient.createThread(workspaceId, {
          title: safeTitle,
          modelSettings: input?.modelSettings,
          chatPreferences: input?.chatPreferences ?? initialChatPreferences,
          personaId: input?.personaId ?? undefined,
          parentThreadId: input?.parentThreadId ?? undefined,
        });
        const { id, title: newTitle } = result.thread;

        rememberChatPreferences(result.thread.chatPreferences);
        const item: ChatItem = {
          ...mapThreadToChatItem(result.thread),
          updatedAt: new Date().toISOString(),
        };
        // A sub-agent conversation nests under its parent wherever that parent
        // is listed; a top-level chat lands in the bucket its visibility names
        // (new chats start private; sharing is an explicit action).
        const parentId = item.parentThreadId;
        const hasParent = (bucket: ChatItem[]) =>
          parentId !== null && bucket.some((chat) => chat.id === parentId);
        if (hasParent(privateChats)) {
          setPrivateChats((value) => insertChildChatItem(value, item) ?? value);
        } else if (hasParent(sharedChats)) {
          setSharedChats((value) => insertChildChatItem(value, item) ?? value);
        } else if (hasParent(archivedChats)) {
          setArchivedChats(
            (value) => insertChildChatItem(value, item) ?? value,
          );
        } else if (isSharedChat(item)) {
          setSharedChats((value) => [item, ...value]);
        } else {
          setPrivateChats((value) => [item, ...value]);
        }
        setMode("thread");
        setActiveChatId(id);
        setThreadTitle(newTitle);

        return { id, title: newTitle };
      } catch {
        return null;
      }
    },
    [
      archivedChats,
      initialChatPreferences,
      privateChats,
      rememberChatPreferences,
      sharedChats,
      t,
      workspaceId,
    ],
  );

  const adoptChat = useCallback(
    (thread: {
      id: string;
      title: string;
      chatPreferences?: ThreadChatPreferences;
      sourceCount?: number | null;
      updatedAt?: string | null;
      visibility?: ChatItem["visibility"] | null;
      parentThreadId?: string | null;
      personaId?: string | null;
    }) => {
      // A single-thread response carries no children; keep the ones the list
      // already shows for this chat.
      const previous = findChatItem(
        [...privateChats, ...sharedChats, ...archivedChats],
        thread.id,
      );
      const item: ChatItem = {
        ...mapThreadToChatItem(thread),
        ...(previous?.children ? { children: previous.children } : {}),
      };
      if (thread.chatPreferences) {
        rememberChatPreferences(thread.chatPreferences);
      }
      const dropElsewhere = (value: ChatItem[]) =>
        removeChatItem(value, item.id);
      const parentId = item.parentThreadId;
      const hasParent = (bucket: ChatItem[]) =>
        parentId !== null && bucket.some((chat) => chat.id === parentId);
      const nestUnderParent = (value: ChatItem[]) =>
        insertChildChatItem(dropElsewhere(value), item) ?? value;
      if (hasParent(privateChats)) {
        setPrivateChats(nestUnderParent);
        setSharedChats(dropElsewhere);
        setArchivedChats(dropElsewhere);
      } else if (hasParent(sharedChats)) {
        setSharedChats(nestUnderParent);
        setPrivateChats(dropElsewhere);
        setArchivedChats(dropElsewhere);
      } else if (hasParent(archivedChats)) {
        setArchivedChats(nestUnderParent);
        setPrivateChats(dropElsewhere);
        setSharedChats(dropElsewhere);
      } else {
        // Route by the thread's own visibility so an opened shared thread
        // lands in the shared bucket rather than being mislabeled private.
        const insert = (value: ChatItem[]) => [item, ...dropElsewhere(value)];
        if (isSharedChat(item)) {
          setSharedChats(insert);
          setPrivateChats(dropElsewhere);
        } else {
          setPrivateChats(insert);
          setSharedChats(dropElsewhere);
        }
        setArchivedChats(dropElsewhere);
      }
      setMode("thread");
      setActiveChatId(item.id);
      setThreadTitle(item.title);
    },
    [archivedChats, privateChats, rememberChatPreferences, sharedChats],
  );

  const archivedChatsLoaded =
    workspaceId !== null && archivedChatsWorkspaceId === workspaceId;
  const visibleArchivedChats = useMemo(
    () => (archivedChatsLoaded ? archivedChats : []),
    [archivedChats, archivedChatsLoaded],
  );
  const hasMoreArchivedChats =
    archivedChatsLoaded && Boolean(archivedChatsCursor);

  const fetchArchivedChats = useCallback(
    async (targetWorkspaceId: string, cursor: string | null) => {
      setIsLoadingArchivedChats(true);
      try {
        const threads = await retryOnceOnServiceUnavailable(() =>
          contentClient.listThreads(targetWorkspaceId, {
            archived: true,
            cursor: cursor ?? undefined,
            limit: THREADS_PAGE_SIZE,
          }),
        );
        const items = threads.items.map(mapThreadToChatItem);
        setArchivedChats((value) => {
          if (!cursor) return items;
          const existing = new Set(value.map((item) => item.id));
          return [...value, ...items.filter((item) => !existing.has(item.id))];
        });
        setArchivedChatsCursor(threads.nextCursor);
        setArchivedChatsWorkspaceId(targetWorkspaceId);
      } finally {
        setIsLoadingArchivedChats(false);
      }
    },
    [],
  );

  const loadArchivedChats = useCallback(async () => {
    if (!workspaceId || archivedChatsLoaded || isLoadingArchivedChats) return;
    await fetchArchivedChats(workspaceId, null);
  }, [
    workspaceId,
    archivedChatsLoaded,
    isLoadingArchivedChats,
    fetchArchivedChats,
  ]);

  const loadMoreArchivedChats = useCallback(async () => {
    if (
      !workspaceId ||
      !archivedChatsLoaded ||
      !archivedChatsCursor ||
      isLoadingArchivedChats
    ) {
      return;
    }
    await fetchArchivedChats(workspaceId, archivedChatsCursor);
  }, [
    workspaceId,
    archivedChatsLoaded,
    archivedChatsCursor,
    isLoadingArchivedChats,
    fetchArchivedChats,
  ]);

  const archiveChat = useCallback(
    async (id: string) => {
      if (!workspaceId) return;

      await contentClient.archiveThread(workspaceId, id, { archived: true });

      const candidate = findChatItem([...sharedChats, ...privateChats], id);
      setSharedChats((value) => removeChatItem(value, id));
      setPrivateChats((value) => removeChatItem(value, id));

      // Before the archived list is first opened it is fetched whole, so the
      // chat only needs adding to a list that is already loaded.
      if (candidate && archivedChatsLoaded) {
        setArchivedChats((value) => insertChatByActivity(value, candidate));
      }
    },
    [workspaceId, sharedChats, privateChats, archivedChatsLoaded],
  );

  const unarchiveChat = useCallback(
    async (id: string) => {
      if (!workspaceId) return;

      await contentClient.archiveThread(workspaceId, id, { archived: false });

      const candidate = findChatItem(archivedChats, id);
      setArchivedChats((value) => removeChatItem(value, id));
      if (!candidate) return;
      if (isSharedChat(candidate)) {
        setSharedChats((value) => insertChatByActivity(value, candidate));
      } else {
        setPrivateChats((value) => insertChatByActivity(value, candidate));
      }
    },
    [workspaceId, archivedChats],
  );

  const renameChat = useCallback(
    async (id: string, title: string) => {
      if (!workspaceId) return;
      const result = await contentClient.renameThread(workspaceId, id, {
        title,
      });
      updateChatTitle(id, result.title);
    },
    [workspaceId, updateChatTitle],
  );

  const pinChat = useCallback(
    async (id: string) => {
      if (!workspaceId) return;
      await contentClient.pinThread(workspaceId, id);
      // A reply that lands after a workspace switch leaves the new list alone.
      setPinnedState((value) =>
        value.workspaceId === workspaceId
          ? {
              workspaceId,
              ids: [id, ...value.ids.filter((pinnedId) => pinnedId !== id)],
            }
          : value,
      );
    },
    [workspaceId],
  );

  const unpinChat = useCallback(
    async (id: string) => {
      if (!workspaceId) return;
      await contentClient.unpinThread(workspaceId, id);
      setPinnedState((value) =>
        value.workspaceId === workspaceId
          ? {
              workspaceId,
              ids: value.ids.filter((pinnedId) => pinnedId !== id),
            }
          : value,
      );
    },
    [workspaceId],
  );

  const pinnedChatIds = useMemo(
    () =>
      workspaceId !== null && pinnedState.workspaceId === workspaceId
        ? pinnedState.ids
        : EMPTY_IDS,
    [pinnedState, workspaceId],
  );

  const removeChatFromState = useCallback(
    (id: string) => {
      setSharedChats((value) => removeChatItem(value, id));
      setPrivateChats((value) => removeChatItem(value, id));
      setArchivedChats((value) => removeChatItem(value, id));

      setActiveChatId((value) => {
        if (value !== id) return value;
        setMode("new");
        setThreadTitle(t("newChat.title"));
        return "";
      });
    },
    [t],
  );

  const deleteChat = useCallback(
    async (id: string) => {
      if (!workspaceId) return;

      // The server deletes the conversations the chat's delegations opened
      // along with it, so an open one is left as well.
      const delegatedIds = new Set(
        delegatedChildChatIds(
          [...privateChats, ...sharedChats, ...archivedChats],
          id,
        ),
      );

      await contentClient.deleteThread(workspaceId, id);
      removeChatFromState(id);

      setActiveChatId((value) => {
        if (!delegatedIds.has(value)) return value;
        setMode("new");
        setThreadTitle(t("newChat.title"));
        return "";
      });
    },
    [
      workspaceId,
      privateChats,
      sharedChats,
      archivedChats,
      removeChatFromState,
      t,
    ],
  );

  const setChatVisibility = useCallback(
    async (id: string, visibility: "private" | "workspace") => {
      if (!workspaceId) return;

      const { thread } = await contentClient.updateThreadVisibility(
        workspaceId,
        id,
        { visibility },
      );
      const previous = findChatItem([...privateChats, ...sharedChats], id);
      const updated: ChatItem = {
        ...mapThreadToChatItem(thread),
        ...(previous?.children ? { children: previous.children } : {}),
      };

      if (updated.parentThreadId) {
        // A nested conversation stays under its parent whatever its own
        // visibility; only the row's own label changes.
        const replace = (item: ChatItem) =>
          item.id === id ? { ...item, ...updated } : item;
        setPrivateChats((value) => mapChatItems(value, replace));
        setSharedChats((value) => mapChatItems(value, replace));
        return;
      }

      // Re-partition from scratch: the toggle both changes the item and moves
      // it across the private/shared boundary, so a single pass that drops it
      // from both buckets and re-adds it to the right one keeps them coherent.
      setPrivateChats((value) => value.filter((item) => item.id !== id));
      setSharedChats((value) => value.filter((item) => item.id !== id));
      const insert = (value: ChatItem[]) =>
        [updated, ...value].sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
      if (isSharedChat(updated)) {
        setSharedChats(insert);
      } else {
        setPrivateChats(insert);
      }
    },
    [privateChats, sharedChats, workspaceId],
  );

  const clearPrivateChats = useCallback(async () => {
    // The assistant's own conversations cannot be deleted (the server
    // refuses), so clearing leaves them in place.
    const clearable = privateChats.filter((item) => !isHostOwnedChat(item));
    const privateIds = new Set(
      clearable.flatMap((item) => [
        item.id,
        ...delegatedChildChatIds(privateChats, item.id),
      ]),
    );

    if (privateIds.size === 0) return;

    if (!workspaceId) return;

    await Promise.all(
      clearable.map((item) => contentClient.deleteThread(workspaceId, item.id)),
    );

    privateIds.forEach(removeChatFromState);

    setActiveChatId((value) => {
      if (!privateIds.has(value)) return value;
      setMode("new");
      setThreadTitle(t("newChat.title"));
      return "";
    });

    if (!workspaceId || !privateChatsCursor) {
      setHasMorePrivateChats(false);
      return;
    }

    setIsLoadingPrivateChats(true);

    try {
      const threads = await fetchChatsPage(workspaceId, privateChatsCursor);
      // Pinned chats are not on later pages; keep the ones still standing.
      const keepPinned = (items: ChatItem[]) =>
        items.filter(
          (item) => pinnedChatIds.includes(item.id) && !privateIds.has(item.id),
        );
      setPrivateChats((value) =>
        mergePinnedChats(threads.private, keepPinned(value)),
      );
      setSharedChats((value) =>
        mergePinnedChats(threads.shared, keepPinned(value)),
      );
      setPrivateChatsCursor(threads.nextCursor);
      setHasMorePrivateChats(Boolean(threads.nextCursor));
    } finally {
      setIsLoadingPrivateChats(false);
    }
  }, [
    workspaceId,
    privateChats,
    privateChatsCursor,
    pinnedChatIds,
    fetchChatsPage,
    removeChatFromState,
    t,
  ]);

  const clearArchivedChats = useCallback(async () => {
    const clearable = visibleArchivedChats.filter(
      (item) => !isHostOwnedChat(item),
    );
    const archivedIds = new Set(
      clearable.flatMap((item) => [
        item.id,
        ...delegatedChildChatIds(visibleArchivedChats, item.id),
      ]),
    );

    if (archivedIds.size === 0) return;

    if (!workspaceId) return;

    await Promise.all(
      clearable.map((item) => contentClient.deleteThread(workspaceId, item.id)),
    );

    archivedIds.forEach(removeChatFromState);

    setActiveChatId((value) => {
      if (!archivedIds.has(value)) return value;
      setMode("new");
      setThreadTitle(t("newChat.title"));
      return "";
    });
  }, [workspaceId, visibleArchivedChats, removeChatFromState, t]);

  const state = useMemo<DashboardChatState>(
    () => ({
      workTarget,
      setWorkTarget,
      mode,
      sourcesVisible,
      organizationId,
      organizationName,
      workspaceId,
      workspaceName,
      workspaces,
      workspaceRecords,
      activeChatId,
      threadTitle,
      sharedChats,
      privateChats,
      archivedChats: visibleArchivedChats,
      pinnedChatIds,
      hasMoreArchivedChats,
      isLoadingArchivedChats,
      hasMorePrivateChats,
      isLoadingPrivateChats,
      isWorkspaceHydrating,
      hasWorkspaceHydrated,
      pendingWorkspaceId,
      workspaceSwitchStatus,
      lastChatTransitionError,
      bootstrapModelCatalog,
      bootstrapCacheHints,
      initialChatPreferences,
      rememberChatPreferences,
      consumeBootstrapModelCatalog,
      toggleSourcesVisible,
      setWorkspaceName,
      createWorkspace,
      renameWorkspace,
      switchWorkspace,
      loadMorePrivateChats,
      loadArchivedChats,
      loadMoreArchivedChats,
      startNewChat,
      createChat,
      adoptChat,
      updateChatTitle,
      updateChatSourceCount,
      refreshChatThread,
      openChat,
      archiveChat,
      unarchiveChat,
      renameChat,
      pinChat,
      unpinChat,
      deleteChat,
      setChatVisibility,
      setThreadMemoryEnabled,
      memoryOverrides,
      clearPrivateChats,
      clearArchivedChats,
    }),
    [
      workTarget,
      mode,
      sourcesVisible,
      organizationId,
      organizationName,
      workspaceId,
      workspaceName,
      workspaces,
      workspaceRecords,
      activeChatId,
      threadTitle,
      sharedChats,
      privateChats,
      visibleArchivedChats,
      pinnedChatIds,
      hasMoreArchivedChats,
      isLoadingArchivedChats,
      hasMorePrivateChats,
      isLoadingPrivateChats,
      isWorkspaceHydrating,
      hasWorkspaceHydrated,
      pendingWorkspaceId,
      workspaceSwitchStatus,
      lastChatTransitionError,
      bootstrapModelCatalog,
      bootstrapCacheHints,
      initialChatPreferences,
      rememberChatPreferences,
      consumeBootstrapModelCatalog,
      toggleSourcesVisible,
      createWorkspace,
      renameWorkspace,
      switchWorkspace,
      openChat,
      createChat,
      adoptChat,
      updateChatTitle,
      updateChatSourceCount,
      refreshChatThread,
      archiveChat,
      unarchiveChat,
      renameChat,
      pinChat,
      unpinChat,
      deleteChat,
      setChatVisibility,
      setThreadMemoryEnabled,
      memoryOverrides,
      clearPrivateChats,
      clearArchivedChats,
      startNewChat,
      loadMorePrivateChats,
      loadArchivedChats,
      loadMoreArchivedChats,
    ],
  );

  return (
    <DashboardChatStateContext.Provider value={state}>
      {children}
    </DashboardChatStateContext.Provider>
  );
}

export function useDashboardChatState() {
  const context = useContext(DashboardChatStateContext);
  if (!context) {
    throw new Error(
      "useDashboardChatState must be used within DashboardChatStateProvider",
    );
  }
  return context;
}
