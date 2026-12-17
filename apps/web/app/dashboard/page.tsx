"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderKanban,
  Loader2,
  Plus,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import {
  ScrollArea,
  ScrollBar,
} from "@sourceweft/ui-web/components/ui/scroll-area";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { trackWorkspaceCreated } from "../../lib/analytics-events";
import { useTeamCreationAvailable } from "../../lib/billing-edition/capabilities";
import { MAX_PINNED_THREADS } from "@sourceweft/contracts";
import type { ThreadListItem } from "@sourceweft/contracts";
import { contentClient, workspaceClient } from "../../lib/sdk";
import { ensureDashboardWorkspace } from "../../lib/dashboard-workspace-bootstrap";
import {
  getStoredDashboardWorkspaceId,
  setStoredDashboardWorkspaceId,
} from "../../lib/dashboard-workspace-context";
import { useDashboardChatState } from "./_components/dashboard-chat-state";
import { useDashboardMobileNav } from "./_components/dashboard-mobile-nav-state";
import { requestDashboardSettings } from "./_components/dashboard-settings-open";
import { DashboardTeamSwitcher } from "./_components/dashboard-team-switcher";
import {
  DashboardHomeOverviewPanelSkeleton,
  DashboardHomeTeamSwitcherSkeleton,
  DashboardHomeWorkspaceRailSkeleton,
} from "../_components/route-loading-skeleton";

type Workspace = {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  createdBy: string | null;
  createdAt: string;
};

type Source = {
  id: string;
  title: string;
  contentText?: string;
  sourceType: string;
  status: string;
  createdAt: string;
  updatedAt: string;
};

type Thread = {
  id: string;
  title: string;
  sourceCount: number;
  createdAt: string;
  updatedAt: string;
};

type WorkspaceWithPreview = Workspace & {
  sources: Source[];
  sourceCount: number;
  threads: Thread[];
};

type Translate = ReturnType<typeof useTranslations>;

type ActivityKind = "workspace" | "source" | "thread";

type ActivityItem = {
  id: string;
  kind: ActivityKind;
  title: string;
  description: string;
  workspaceName: string;
  badgeLabel: string;
  badgeTone: string;
  updatedAt: string;
};

const RECENT_CHATS_LIMIT = 5;

/** The most recently active chats, newest first, each once. */
function recentChats(items: ThreadListItem[]) {
  const activity = (item: ThreadListItem) =>
    Date.parse(item.lastMessageAt ?? item.createdAt);
  const unique = new Map(items.map((item) => [item.id, item]));
  return [...unique.values()]
    .sort((a, b) => activity(b) - activity(a))
    .slice(0, RECENT_CHATS_LIMIT);
}

function formatRelative(value: string, t: Translate) {
  const time = new Date(value).getTime();
  const delta = Date.now() - time;
  const minute = 1000 * 60;
  const hour = minute * 60;
  const day = hour * 24;

  if (delta < minute) return t("relativeTime.justNow");
  if (delta < hour)
    return t("relativeTime.minutes", {
      count: Math.max(1, Math.floor(delta / minute)),
    });
  if (delta < day)
    return t("relativeTime.hours", {
      count: Math.max(1, Math.floor(delta / hour)),
    });
  return t("relativeTime.days", {
    count: Math.max(1, Math.floor(delta / day)),
  });
}

function getWorkspaceLastActivity(workspace: WorkspaceWithPreview) {
  return (
    [
      workspace.createdAt,
      ...workspace.sources.map((source) => source.updatedAt),
      ...workspace.threads.map((thread) => thread.updatedAt),
    ].sort(
      (left, right) => new Date(right).getTime() - new Date(left).getTime(),
    )[0] ?? workspace.createdAt
  );
}

function WorkspaceCover({ workspace }: { workspace: WorkspaceWithPreview }) {
  const t = useTranslations("dashboardHome");
  const visibleSources = workspace.sources.slice(0, 4);
  const extraCount = Math.max(0, workspace.sourceCount - visibleSources.length);
  const cardWidth = visibleSources.length <= 2 ? 116 : 100;
  const overlapStep = visibleSources.length <= 2 ? 50 : 32;
  const stackWidth =
    cardWidth + Math.max(0, visibleSources.length - 1) * overlapStep;

  return (
    <div className="relative h-40 w-full min-w-0 overflow-hidden rounded-[18px] bg-linear-to-b from-muted/20 to-muted/35 p-3">
      {visibleSources.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center rounded-[14px] bg-background/65 text-center">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <Folder className="h-4.5 w-4.5" />
          </div>
          <div className="mt-2.5 text-sm font-medium text-foreground">
            {t("cover.noFilesYet")}
          </div>
          <div className="mt-1 max-w-36 text-xs leading-5 text-muted-foreground/85">
            {t("cover.addSourcesDescription")}
          </div>
        </div>
      ) : (
        <div className="relative h-full min-w-0 overflow-hidden rounded-[14px]">
          <div className="pointer-events-none absolute inset-x-8 bottom-2 h-8 rounded-full bg-foreground/[0.035] blur-md" />
          {visibleSources.map((source, index) => {
            const left = `calc(50% - ${stackWidth / 2}px + ${
              index * overlapStep
            }px)`;
            const zIndex = visibleSources.length + index;

            return (
              <div
                className={cn(
                  "group/source absolute bottom-2 top-1 flex min-w-0 origin-bottom-left flex-col overflow-hidden rounded-[11px] border border-border/70 bg-background px-2.5 py-2.5 shadow-[4px_8px_16px_-14px_rgba(15,23,42,0.38)] transition-all duration-200 hover:-translate-y-0.5 hover:border-border hover:shadow-[6px_10px_18px_-14px_rgba(15,23,42,0.46)]",
                )}
                key={source.id}
                style={{ left, width: `${cardWidth}px`, zIndex }}
                title={source.title}
              >
                <div className="pointer-events-none absolute inset-y-0 right-0 w-3 bg-linear-to-l from-muted/25 to-transparent" />
                <div className="mb-2.5 h-1.5 w-8 rounded-full bg-muted" />
                <div className="min-h-0 min-w-0 flex-1">
                  <div className="line-clamp-4 break-words text-[10.5px] font-semibold leading-3.5 text-foreground">
                    {source.title}
                  </div>
                  <div className="mt-2.5 space-y-1.5">
                    <div className="h-1 rounded-full bg-muted/70" />
                    <div className="h-1 w-3/4 rounded-full bg-muted/50" />
                    <div className="h-1 w-1/2 rounded-full bg-muted/40" />
                  </div>
                </div>
              </div>
            );
          })}

          {extraCount > 0 ? (
            <div className="absolute right-3 top-3 rounded-full bg-background/90 px-2 py-1 text-[10px] font-medium text-muted-foreground shadow-sm ring-1 ring-border/60">
              {t("cover.extraFiles", { count: extraCount })}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function getSourceTypeLabel(sourceType: string, t: Translate) {
  switch (sourceType) {
    case "file_upload":
    case "manual_upload":
      return t("sourceType.file");
    case "web_url":
      return t("sourceType.web");
    case "youtube":
      return t("sourceType.video");
    case "note":
      return t("sourceType.note");
    case "artifact":
      return t("sourceType.artifact");
    case "connector":
      return t("sourceType.connector");
    default:
      return t("sourceType.source");
  }
}

function getActivityBadgeTone(kind: ActivityKind) {
  switch (kind) {
    case "workspace":
      return "bg-violet-500/10 text-violet-700 dark:text-violet-300";
    case "thread":
      return "bg-blue-500/10 text-blue-700 dark:text-blue-300";
    case "source":
      return "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300";
  }
}

function sortWorkspacesByRecent(workspaces: WorkspaceWithPreview[]) {
  return [...workspaces].sort(
    (left, right) =>
      new Date(getWorkspaceLastActivity(right)).getTime() -
      new Date(getWorkspaceLastActivity(left)).getTime(),
  );
}

function buildActivityItems(
  workspaces: WorkspaceWithPreview[],
  t: Translate,
): ActivityItem[] {
  const items = workspaces.flatMap((workspace) => {
    const workspaceItem: ActivityItem = {
      id: `workspace:${workspace.id}`,
      kind: "workspace",
      title: workspace.name,
      description: t("activity.created"),
      workspaceName: workspace.name,
      badgeLabel: t("badge.workspace"),
      badgeTone: getActivityBadgeTone("workspace"),
      updatedAt: workspace.createdAt,
    };

    const sourceItems: ActivityItem[] = workspace.sources.map((source) => ({
      id: `source:${source.id}`,
      kind: "source",
      title: source.title,
      description:
        source.updatedAt === source.createdAt
          ? t("activity.added")
          : t("activity.updated"),
      workspaceName: workspace.name,
      badgeLabel: getSourceTypeLabel(source.sourceType, t),
      badgeTone: getActivityBadgeTone("source"),
      updatedAt: source.updatedAt,
    }));

    const threadItems: ActivityItem[] = workspace.threads.map((thread) => ({
      id: `thread:${thread.id}`,
      kind: "thread",
      title: thread.title,
      description:
        thread.sourceCount > 0
          ? t("activity.sourceCount", { count: thread.sourceCount })
          : t("activity.updated"),
      workspaceName: workspace.name,
      badgeLabel: t("badge.chat"),
      badgeTone: getActivityBadgeTone("thread"),
      updatedAt: thread.updatedAt,
    }));

    return [workspaceItem, ...sourceItems, ...threadItems];
  });

  return items
    .sort(
      (left, right) =>
        new Date(right.updatedAt).getTime() -
        new Date(left.updatedAt).getTime(),
    )
    .slice(0, 5);
}

function SectionTitle({ title }: { title: string }) {
  return (
    <div>
      <h2 className="text-[1.6rem] font-semibold tracking-tight text-foreground md:text-[1.75rem]">
        {title}
      </h2>
    </div>
  );
}

function OverviewPanel({
  canCreate,
  createLoading,
  featuredWorkspace,
  onCreateWorkspace,
  onOpenWorkspace,
  openLoading,
  recentActivity,
}: {
  canCreate: boolean;
  createLoading: boolean;
  featuredWorkspace: WorkspaceWithPreview | null;
  onCreateWorkspace: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  openLoading: boolean;
  recentActivity: ActivityItem[];
}) {
  const t = useTranslations("dashboardHome");

  return (
    <div className="overflow-hidden rounded-[28px] border border-border/80 bg-card lg:min-h-[430px]">
      <div className="grid lg:grid-cols-[minmax(0,1.05fr)_minmax(320px,0.95fr)]">
        <div className="border-b border-border/70 px-7 py-7 lg:border-b-0 lg:border-r lg:px-8 lg:py-8">
          <div className="flex h-full flex-col justify-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-background text-muted-foreground shadow-sm dark:shadow-none">
              <FolderKanban className="h-7 w-7" />
            </div>

            <h1 className="mt-6 text-[1.9rem] font-semibold leading-tight tracking-tight text-foreground md:text-[2.2rem]">
              {featuredWorkspace
                ? t("overview.resumeIn", { name: featuredWorkspace.name })
                : t("overview.createFirstTitle")}
            </h1>

            <p className="mt-3 max-w-2xl text-sm leading-7 text-muted-foreground md:text-base">
              {featuredWorkspace
                ? t("overview.resumeDescription")
                : t("overview.setupDescription")}
            </p>

            <div className="mt-6 flex flex-wrap gap-2">
              {featuredWorkspace ? (
                <Button
                  className="rounded-xl"
                  disabled={openLoading}
                  onClick={() => onOpenWorkspace(featuredWorkspace.id)}
                >
                  {t("overview.openWorkspace")}
                  {openLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowRight className="h-4 w-4" />
                  )}
                </Button>
              ) : null}

              <Button
                className="rounded-xl"
                disabled={!canCreate || createLoading}
                onClick={onCreateWorkspace}
                variant={featuredWorkspace ? "outline" : "default"}
              >
                {createLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                {t("actions.createWorkspace")}
              </Button>
            </div>

            {featuredWorkspace ? (
              <div className="mt-7 flex flex-wrap gap-2">
                <span className="rounded-full border border-border bg-background px-3 py-1.5 text-sm text-foreground">
                  {t("workspace.sources", {
                    count: featuredWorkspace.sourceCount,
                  })}
                </span>
                <span className="rounded-full border border-border bg-background px-3 py-1.5 text-sm text-muted-foreground">
                  {t("workspace.updated", {
                    time: formatRelative(
                      getWorkspaceLastActivity(featuredWorkspace),
                      t,
                    ),
                  })}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        <div className="px-7 py-7 lg:px-8 lg:py-8">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 border-b border-border/70 pb-3 text-sm font-medium text-muted-foreground">
            <span>{t("overview.activityColumn")}</span>
            <span>{t("overview.typeColumn")}</span>
          </div>

          <div className="divide-y divide-border/70">
            {recentActivity.length === 0 ? (
              <div className="py-8 text-sm leading-6 text-muted-foreground">
                {t("overview.activityEmpty")}
              </div>
            ) : null}
            {recentActivity.map((item) => (
              <div
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 py-4"
                key={item.id}
              >
                <div className="min-w-0">
                  <div className="truncate text-[1.02rem] font-medium text-foreground">
                    {item.title}
                  </div>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                    <span className="whitespace-nowrap">
                      {item.description}
                    </span>
                    {item.kind !== "workspace" ? (
                      <>
                        <span>·</span>
                        <span className="truncate">{item.workspaceName}</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span className="whitespace-nowrap">
                      {formatRelative(item.updatedAt, t)}
                    </span>
                  </div>
                </div>
                <div className="flex items-start">
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-1 text-xs font-medium",
                      item.badgeTone,
                    )}
                  >
                    {item.badgeLabel}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function CreateWorkspaceCard({
  disabled,
  onCreate,
}: {
  disabled?: boolean;
  onCreate: () => void;
}) {
  const t = useTranslations("dashboardHome");

  return (
    <button
      className="min-h-[246px] w-full overflow-hidden rounded-[20px] border border-border/80 bg-card p-3 text-left transition-all duration-200 hover:border-foreground/20 hover:shadow-[0_10px_28px_-22px_rgba(15,23,42,0.26)] disabled:cursor-not-allowed disabled:opacity-60 dark:hover:shadow-none"
      disabled={disabled}
      onClick={onCreate}
      type="button"
    >
      <div className="flex h-40 items-center justify-center rounded-[18px] bg-muted/35">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
          <Plus className="h-6 w-6" />
        </div>
      </div>

      <div className="px-1.5 pb-1 pt-3.5">
        <div className="text-base font-semibold tracking-tight text-foreground">
          {t("createCard.title")}
        </div>
        <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
          {t("createCard.description")}
        </p>
      </div>
    </button>
  );
}

function WorkspaceCard({
  onOpen,
  workspace,
}: {
  onOpen: (workspaceId: string) => void;
  workspace: WorkspaceWithPreview;
}) {
  const t = useTranslations("dashboardHome");

  return (
    <button
      className="min-h-[246px] w-full overflow-hidden rounded-[20px] border border-border/80 bg-card p-3 text-left transition-all duration-200 hover:border-foreground/20 hover:shadow-[0_10px_28px_-22px_rgba(15,23,42,0.26)] dark:hover:shadow-none"
      onClick={() => onOpen(workspace.id)}
      type="button"
    >
      <WorkspaceCover workspace={workspace} />

      <div className="flex items-start justify-between gap-3 px-1.5 pb-1 pt-3.5">
        <div className="min-w-0">
          <div className="line-clamp-1 text-base font-semibold leading-6 tracking-tight text-foreground">
            {workspace.name}
          </div>
          <div className="mt-1 text-[12.5px] text-muted-foreground">
            {t("workspace.updated", {
              time: formatRelative(getWorkspaceLastActivity(workspace), t),
            })}
          </div>
        </div>
        <div className="shrink-0 rounded-full bg-muted/70 px-2 py-1 text-[11px] font-medium text-muted-foreground">
          {t("workspace.files", { count: workspace.sourceCount })}
        </div>
      </div>
    </button>
  );
}

/**
 * The workspaces the chat bootstrap loaded for `organizationId`, when they
 * still match the chat state's live list (same ids and names: nothing was
 * created, deleted or renamed since). Otherwise null, and the caller asks the
 * server.
 */
function workspacesFromBootstrap(
  organizationId: string,
  records: Workspace[],
  live: Array<{ id: string; name: string }>,
  activeWorkspaceId: string | null,
): { active: Workspace | null; items: Workspace[] } | null {
  if (records.length === 0 || records.length !== live.length) {
    return null;
  }
  const liveNames = new Map(live.map((item) => [item.id, item.name]));
  const current = records.every(
    (record) =>
      record.organizationId === organizationId &&
      liveNames.get(record.id) === record.name,
  );
  if (!current) {
    return null;
  }
  return {
    active:
      records.find((record) => record.id === activeWorkspaceId) ??
      records[0] ??
      null,
    items: records,
  };
}

export default function DashboardPage() {
  const t = useTranslations("dashboardHome");
  const router = useRouter();
  const teamCreationAvailable = useTeamCreationAvailable();
  const { openMePanel } = useDashboardMobileNav();
  const dashboardState = useDashboardChatState();
  const resolvedOrganizationId = dashboardState.organizationId;

  const [workspaces, setWorkspaces] = useState<WorkspaceWithPreview[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [createLoading, setCreateLoading] = useState(false);
  const [openingWorkspaceId, setOpeningWorkspaceId] = useState<string | null>(
    null,
  );
  const openWorkspaceRequestRef = useRef(0);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(
    null,
  );
  // The organization whose workspaces are shown or loading. The chat state
  // can hydrate more than once for the same organization (the auth session's
  // organization arrives after the first bootstrap); those passes must not
  // bring the skeleton back or fetch the list again.
  const requestedOrganizationIdRef = useRef<string | null>(null);
  const {
    workspaceId: bootstrapWorkspaceId,
    workspaceRecords,
    workspaces: liveWorkspaces,
  } = dashboardState;

  useEffect(() => {
    if (dashboardState.isWorkspaceHydrating) {
      return;
    }
    if (!resolvedOrganizationId) {
      requestedOrganizationIdRef.current = null;
      setWorkspaces([]);
      setActiveWorkspaceId(null);
      setLoading(false);
      return;
    }
    if (requestedOrganizationIdRef.current === resolvedOrganizationId) {
      return;
    }
    requestedOrganizationIdRef.current = resolvedOrganizationId;
    const organizationId = resolvedOrganizationId;
    const isCurrent = () =>
      requestedOrganizationIdRef.current === organizationId;
    // The chat bootstrap that just finished already listed these workspaces.
    const bootstrapped = workspacesFromBootstrap(
      organizationId,
      workspaceRecords,
      liveWorkspaces,
      bootstrapWorkspaceId,
    );

    async function loadWorkspaces() {
      setLoading(true);

      try {
        const workspaceResponse =
          bootstrapped ?? (await ensureDashboardWorkspace(organizationId));

        const withPreviews = await Promise.all(
          workspaceResponse.items.map(async (workspace: Workspace) => {
            const [sourceResult, threadResult, pinnedResult] =
              await Promise.allSettled([
                contentClient.listSources(workspace.id, { view: "tree" }),
                contentClient.listThreads(workspace.id, {
                  limit: RECENT_CHATS_LIMIT,
                }),
                // The main list leaves pinned chats out; recent activity
                // includes them.
                contentClient.listThreads(workspace.id, {
                  pinned: true,
                  limit: MAX_PINNED_THREADS,
                }),
              ]);
            const sourceResponse =
              sourceResult.status === "fulfilled" ? sourceResult.value : null;
            const threadResponse = {
              items: recentChats([
                ...(threadResult.status === "fulfilled"
                  ? threadResult.value.items
                  : []),
                ...(pinnedResult.status === "fulfilled"
                  ? pinnedResult.value.items
                  : []),
              ]),
            };
            const sources: Source[] = (sourceResponse?.items ?? []).map(
              (source: {
                id: string;
                title?: string;
                contentText?: string;
                sourceType?: string;
                status?: string;
                createdAt?: string;
                updatedAt?: string;
              }) => ({
                id: source.id,
                title: source.title ?? t("fallback.untitledSource"),
                contentText: source.contentText ?? source.title ?? "",
                sourceType: source.sourceType ?? "source",
                status: source.status ?? "created",
                createdAt: source.createdAt ?? workspace.createdAt,
                updatedAt: source.updatedAt ?? workspace.createdAt,
              }),
            );
            const threads: Thread[] = (threadResponse?.items ?? []).map(
              (thread: {
                id: string;
                title?: string;
                sourceCount?: number;
                createdAt?: string;
                updatedAt?: string;
              }) => ({
                id: thread.id,
                title: thread.title ?? t("fallback.untitledChat"),
                sourceCount: thread.sourceCount ?? 0,
                createdAt: thread.createdAt ?? workspace.createdAt,
                updatedAt: thread.updatedAt ?? workspace.createdAt,
              }),
            );

            return {
              ...workspace,
              sourceCount: sourceResponse?.items?.length ?? 0,
              sources: sources.slice(0, 4),
              threads,
            };
          }),
        );

        if (!isCurrent()) {
          return;
        }
        setWorkspaces(withPreviews);
        const storedWorkspaceId = getStoredDashboardWorkspaceId(organizationId);
        const resolvedWorkspace =
          withPreviews.find(
            (workspace) => workspace.id === storedWorkspaceId,
          ) ??
          withPreviews.find(
            (workspace) => workspace.id === workspaceResponse.active?.id,
          ) ??
          withPreviews[0] ??
          null;

        setActiveWorkspaceId(resolvedWorkspace?.id ?? null);
        setLoading(false);
      } catch {
        if (!isCurrent()) {
          return;
        }
        // Let a later pass for this organization try again.
        requestedOrganizationIdRef.current = null;
        toast.error(t("toasts.loadFailed"));
        setLoading(false);
      }
    }

    void loadWorkspaces();
    // The bootstrap's lists are inputs only for the first load of an
    // organization; when they change later, the check above returns early.
  }, [
    bootstrapWorkspaceId,
    dashboardState.isWorkspaceHydrating,
    liveWorkspaces,
    resolvedOrganizationId,
    t,
    workspaceRecords,
  ]);

  const canCreateWorkspace = Boolean(resolvedOrganizationId);
  const workspaceCollection = workspaces;
  const hasSearchQuery = Boolean(search.trim());
  const recentWorkspaces = useMemo(
    () => sortWorkspacesByRecent(workspaceCollection),
    [workspaceCollection],
  );

  const filteredWorkspaces = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) {
      return recentWorkspaces;
    }

    return recentWorkspaces.filter(
      (workspace) =>
        workspace.name.toLowerCase().includes(query) ||
        workspace.slug.toLowerCase().includes(query) ||
        workspace.sources.some((source) =>
          source.title.toLowerCase().includes(query),
        ),
    );
  }, [recentWorkspaces, search]);

  const featuredWorkspace =
    recentWorkspaces.find((workspace) => workspace.id === activeWorkspaceId) ??
    recentWorkspaces[0] ??
    null;
  const recentActivity = useMemo(
    () => buildActivityItems(workspaceCollection, t),
    [t, workspaceCollection],
  );
  const recentScrollRef = useRef<HTMLDivElement>(null);

  function scrollRecent(direction: "prev" | "next") {
    const viewport = recentScrollRef.current?.querySelector<HTMLDivElement>(
      '[data-slot="scroll-area-viewport"]',
    );

    if (!viewport) return;

    const step = Math.max(260, Math.floor(viewport.clientWidth * 0.78));
    const left = direction === "next" ? step : -step;
    viewport.scrollBy({ left, behavior: "smooth" });
  }

  function handleRecentWheel(event: React.WheelEvent<HTMLDivElement>) {
    const viewport = recentScrollRef.current?.querySelector<HTMLDivElement>(
      '[data-slot="scroll-area-viewport"]',
    );

    if (!viewport) return;

    const horizontalDelta =
      Math.abs(event.deltaX) > 0 || event.shiftKey
        ? event.deltaX || event.deltaY
        : 0;
    const mappedDelta =
      horizontalDelta !== 0 || Math.abs(event.deltaY) < Math.abs(event.deltaX)
        ? horizontalDelta
        : event.deltaY;

    if (mappedDelta === 0) return;

    const maxLeft = viewport.scrollWidth - viewport.clientWidth;
    const atStart = viewport.scrollLeft <= 0;
    const atEnd = viewport.scrollLeft >= maxLeft - 1;
    const movingRight = mappedDelta > 0;
    const canConsume = movingRight ? !atEnd : !atStart;

    if (!canConsume) return;

    event.preventDefault();
    viewport.scrollLeft += mappedDelta;
  }

  async function handleCreateWorkspace() {
    if (!resolvedOrganizationId) {
      toast.error(t("toasts.noActiveTeam"));
      return;
    }

    setCreateLoading(true);

    try {
      const name = t("workspace.defaultName", {
        number: workspaces.length + 1,
      });
      const workspace = await workspaceClient.createWorkspace(
        resolvedOrganizationId,
        { name },
      );
      trackWorkspaceCreated();

      toast.success(t("toasts.created", { name: workspace.name }));
      setStoredDashboardWorkspaceId(resolvedOrganizationId, workspace.id);
      setActiveWorkspaceId(workspace.id);
      const switched = await dashboardState.switchWorkspace(
        workspace.id,
        workspace.name,
      );
      if (switched === "switched") {
        router.push("/dashboard/chat");
      } else if (switched === "failed") {
        toast.error(t("toasts.openFailed"));
      }
    } catch {
      toast.error(t("toasts.createFailed"));
    } finally {
      setCreateLoading(false);
    }
  }

  async function handleOpenWorkspace(workspaceId: string) {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const request = ++openWorkspaceRequestRef.current;

    setStoredDashboardWorkspaceId(resolvedOrganizationId, workspaceId);
    setActiveWorkspaceId(workspaceId);
    setOpeningWorkspaceId(workspaceId);

    try {
      const switched = await dashboardState.switchWorkspace(
        workspaceId,
        workspace?.name,
      );
      if (switched === "switched") {
        router.push("/dashboard/chat");
      } else if (switched === "failed") {
        toast.error(t("toasts.openFailed"));
      }
      // "superseded": a newer switch owns the outcome; stay quiet.
    } finally {
      // Only the latest open request clears the pending state, so a click that
      // superseded this one keeps its own spinner.
      if (openWorkspaceRequestRef.current === request) {
        setOpeningWorkspaceId(null);
      }
    }
  }

  function handleAddTeam() {
    // Phones have no settings dialog to take this: the Me page has the section.
    if (!requestDashboardSettings("team")) {
      openMePanel("team");
    }
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20">
      <header className="sticky top-0 z-10 shrink-0 border-b border-border/70 bg-background/95 backdrop-blur">
        <div className="flex min-h-16 items-center justify-between gap-2 px-3 py-2 md:h-16 md:gap-3 md:px-6 md:py-0 xl:px-8">
          <div className="flex min-w-0 items-center gap-2 md:gap-3">
            <DashboardTeamSwitcher
              className="max-w-[48vw]"
              fallback={<DashboardHomeTeamSwitcherSkeleton />}
              onAddTeam={teamCreationAvailable ? handleAddTeam : undefined}
              size="sm"
            />
          </div>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 md:gap-3">
            <div className="relative min-w-0 w-full max-w-[42vw] md:max-w-72">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted-foreground">
                <Search className="h-4 w-4" />
              </div>
              <Input
                className="h-10 rounded-xl pl-10 pr-3 text-sm"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("search.placeholder")}
                value={search}
              />
            </div>
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-9 p-4 pb-10 md:p-6 md:pb-12 xl:p-8 xl:pb-16">
          <section className="hidden space-y-4 md:block">
            <SectionTitle title={t("sections.home")} />

            {loading ? (
              <DashboardHomeOverviewPanelSkeleton />
            ) : (
              <OverviewPanel
                canCreate={canCreateWorkspace}
                createLoading={createLoading}
                featuredWorkspace={featuredWorkspace}
                onCreateWorkspace={() => void handleCreateWorkspace()}
                onOpenWorkspace={(workspaceId) =>
                  void handleOpenWorkspace(workspaceId)
                }
                openLoading={
                  featuredWorkspace !== null &&
                  openingWorkspaceId === featuredWorkspace.id
                }
                recentActivity={recentActivity}
              />
            )}
          </section>

          <section className="flex flex-col gap-4">
            <div
              className={cn(
                "items-center justify-between gap-3",
                hasSearchQuery ? "flex" : "hidden md:flex",
              )}
            >
              <SectionTitle
                title={
                  hasSearchQuery
                    ? t("sections.searchResults")
                    : t("sections.recentWorkspaces")
                }
              />

              <div className="hidden items-center gap-2 md:flex">
                <Button
                  aria-label={t("rail.scrollLeft")}
                  className="h-8 w-8 rounded-full"
                  onClick={() => scrollRecent("prev")}
                  size="icon"
                  variant="outline"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  aria-label={t("rail.scrollRight")}
                  className="h-8 w-8 rounded-full"
                  onClick={() => scrollRecent("next")}
                  size="icon"
                  variant="outline"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {loading ? (
              <DashboardHomeWorkspaceRailSkeleton includeCreate={false} />
            ) : filteredWorkspaces.length === 0 ? (
              <div className="flex min-h-[240px] flex-col items-center justify-center gap-4 rounded-[28px] border border-dashed border-border/80 bg-card px-6 py-12 text-center">
                <div className="rounded-full border border-border bg-background p-4 text-muted-foreground">
                  {hasSearchQuery ? (
                    <Search className="h-6 w-6" />
                  ) : (
                    <Folder className="h-6 w-6" />
                  )}
                </div>
                <div>
                  <p className="text-base font-medium text-foreground">
                    {hasSearchQuery ? t("empty.searchTitle") : t("empty.title")}
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {hasSearchQuery
                      ? t("empty.searchDescription")
                      : t("empty.description")}
                  </p>
                </div>
                {!hasSearchQuery ? (
                  <Button
                    className="rounded-xl"
                    disabled={!canCreateWorkspace || createLoading}
                    onClick={() => void handleCreateWorkspace()}
                  >
                    {createLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                    {t("actions.createWorkspace")}
                  </Button>
                ) : null}
              </div>
            ) : (
              <div onWheel={handleRecentWheel} ref={recentScrollRef}>
                <ScrollArea className="w-full">
                  <div className="flex min-w-0 flex-wrap items-stretch gap-3 pb-3 md:flex-nowrap md:pr-1">
                    {!hasSearchQuery ? (
                      <div className="hidden w-[292px] shrink-0 md:block">
                        <CreateWorkspaceCard
                          disabled={!canCreateWorkspace || createLoading}
                          onCreate={() => void handleCreateWorkspace()}
                        />
                      </div>
                    ) : null}

                    {filteredWorkspaces.map((workspace) => (
                      <div
                        className="max-md:w-full md:w-[292px] md:shrink-0"
                        key={workspace.id}
                      >
                        <WorkspaceCard
                          onOpen={(workspaceId) =>
                            void handleOpenWorkspace(workspaceId)
                          }
                          workspace={workspace}
                        />
                      </div>
                    ))}
                  </div>
                  <ScrollBar className="hidden" orientation="horizontal" />
                </ScrollArea>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
