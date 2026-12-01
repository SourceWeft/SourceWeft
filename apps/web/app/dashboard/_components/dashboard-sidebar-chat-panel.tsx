"use client";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Archive,
  ArchiveRestore,
  Bot,
  Brain,
  CalendarClock,
  ConciergeBell,
  Download,
  ExternalLink,
  Link2,
  PanelRightOpen,
  ListFilter,
  MessagesSquare,
  X,
  ChevronDown,
  Search,
  Lock,
  MoreHorizontal,
  PanelsTopLeft,
  PenSquare,
  Pencil,
  Pin,
  PinOff,
  Share,
  Share2,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { MAX_PINNED_THREADS, type Persona } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sourceweft/ui-web/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuItem,
} from "@sourceweft/ui-web/components/ui/sidebar";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@sourceweft/ui-web/components/ui/tooltip";
import {
  getSidebarChatItems,
  splitPinnedChats,
  type SidebarChatFilter,
} from "./dashboard-sidebar-chat-list";
import { mapThreadToChatItem } from "./dashboard-chat-items";
import { useChatExport } from "./use-chat-export";
import { useChatSearch, type ChatSearchState } from "./use-chat-search";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { formatShortRelativeTime } from "../../../lib/relative-time";
import {
  DASHBOARD_WORKSPACE_SHORTCUT_LIMIT,
  formatDashboardShortcut,
  getDashboardWorkspaceShortcutKeys,
  useDashboardShortcutPlatform,
} from "./dashboard-shortcuts";
import { contentClient } from "../../../lib/sdk";
import { authClient } from "../../../lib/auth-client";
import { isSharedChat, type ChatItem } from "./dashboard-chat-types";
import { isHostOwnedChat } from "./host-owned-chat";
import {
  canToggleThreadMemory,
  resolveThreadMemoryEnabled,
} from "./thread-memory";
import { DashboardPersonaManager } from "./dashboard-persona-manager";
import { ShareChatDialog } from "./share-chat-dialog";
import { DeleteChatDialog } from "./delete-chat-dialog";

function WorkspaceSwitcher({
  workspaceId,
  activeWorkspace,
  workspaces,
  onCreateWorkspace,
  onRenameWorkspace,
  onWorkspaceChange,
}: {
  workspaceId: string | null;
  activeWorkspace: string;
  workspaces: Array<{ id: string; name: string }>;
  onCreateWorkspace: (name: string) => Promise<void>;
  onRenameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  onWorkspaceChange: (workspaceId: string) => void;
}) {
  const t = useTranslations("dashboardNav");
  const [createOpen, setCreateOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [workspaceNameInput, setWorkspaceNameInput] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const shortcutPlatform = useDashboardShortcutPlatform();

  const activeWorkspaceRecord =
    workspaces.find((workspace) => workspace.id === workspaceId) ?? null;

  const handleCreateWorkspace = async () => {
    const name = workspaceNameInput.trim();
    if (!name || isSaving) return;

    setIsSaving(true);
    try {
      await onCreateWorkspace(name);
      setWorkspaceNameInput("");
      setCreateOpen(false);
    } catch {
      toast.error(t("workspace.createError"));
    } finally {
      setIsSaving(false);
    }
  };

  const handleRenameWorkspace = async () => {
    const name = workspaceNameInput.trim();
    if (!workspaceId || !name || isSaving) return;

    setIsSaving(true);
    try {
      await onRenameWorkspace(workspaceId, name);
      setWorkspaceNameInput("");
      setRenameOpen(false);
    } catch {
      toast.error(t("workspace.renameError"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-sidebar-accent focus-visible:bg-sidebar-accent aria-expanded:bg-sidebar-accent"
            type="button"
          >
            <PanelsTopLeft className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate font-medium text-left">
              {activeWorkspace}
            </span>
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="w-64 rounded-lg"
          align="start"
          side="bottom"
          sideOffset={4}
        >
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {t("workspace.workspaces")}
          </DropdownMenuLabel>
          {workspaces.map((workspace, index) => (
            <DropdownMenuItem
              key={workspace.id}
              onClick={() => onWorkspaceChange(workspace.id)}
              className={cn(
                "gap-2 p-2",
                workspace.id === workspaceId && "bg-accent/60",
              )}
            >
              <span className="flex-1 truncate text-left">
                {workspace.name}
              </span>
              {index < DASHBOARD_WORKSPACE_SHORTCUT_LIMIT ? (
                <span className="text-xs text-muted-foreground">
                  {formatDashboardShortcut(
                    getDashboardWorkspaceShortcutKeys(index, shortcutPlatform),
                  )}
                </span>
              ) : null}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="gap-2 p-2"
            disabled={!activeWorkspaceRecord}
            onSelect={() => {
              setWorkspaceNameInput(
                activeWorkspaceRecord?.name ?? activeWorkspace,
              );
              setRenameOpen(true);
            }}
          >
            <span className="flex-1 truncate font-medium text-left">
              {t("workspace.rename")}
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-2 p-2"
            onSelect={() => {
              setWorkspaceNameInput(
                t("workspace.defaultName", {
                  number: workspaces.length + 1,
                }),
              );
              setCreateOpen(true);
            }}
          >
            <span className="flex-1 truncate font-medium text-left">
              {t("workspace.add")}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workspace.add")}</DialogTitle>
            <DialogDescription>
              {t("workspace.addDescription")}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            onChange={(event) => setWorkspaceNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleCreateWorkspace();
              }
            }}
            placeholder={t("workspace.namePlaceholder")}
            value={workspaceNameInput}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!workspaceNameInput.trim() || isSaving}
              onClick={() => void handleCreateWorkspace()}
              type="button"
            >
              {isSaving ? t("workspace.creating") : t("workspace.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workspace.rename")}</DialogTitle>
            <DialogDescription>
              {t("workspace.renameDescription")}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            onChange={(event) => setWorkspaceNameInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleRenameWorkspace();
              }
            }}
            placeholder={t("workspace.namePlaceholder")}
            value={workspaceNameInput}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRenameOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!workspaceNameInput.trim() || isSaving}
              onClick={() => void handleRenameWorkspace()}
              type="button"
            >
              {isSaving ? t("workspace.saving") : t("workspace.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Picks the persona that will own a new thread. Used both for a top-level
 * agent chat and for a sub-agent nested under a parent; the caller decides
 * where the thread goes, the dialog only chooses who drives it.
 */
function PersonaPickerDialog({
  onManage,
  onOpenChange,
  onPick,
  open,
  parentTitle,
  refreshToken,
  workspaceId,
}: {
  /** Opens the persona manager; the picker refetches when it closes. */
  onManage: () => void;
  onOpenChange: (open: boolean) => void;
  onPick: (personaId: string) => Promise<void>;
  open: boolean;
  parentTitle: string | null;
  /** Bumped whenever a persona was created, edited, or removed. */
  refreshToken: number;
  workspaceId: string | null;
}) {
  const t = useTranslations("dashboardNav.personaPicker");
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [pickingSlug, setPickingSlug] = useState<string | null>(null);

  // Personas are fetched whenever the picker opens, so an agent authored in
  // the manager a moment ago is already listed.
  const loadPersonas = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    setIsLoading(true);
    setHasError(false);
    try {
      const result = await contentClient.listPersonas(workspaceId);
      setPersonas(result.items);
    } catch {
      setHasError(true);
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (open && workspaceId) {
      void loadPersonas();
    }
    // refreshToken is a deliberate dependency: it forces a refetch after edits.
  }, [loadPersonas, open, refreshToken, workspaceId]);

  const handlePick = async (persona: Persona) => {
    if (pickingSlug) return;
    setPickingSlug(persona.id);
    try {
      await onPick(persona.id);
      onOpenChange(false);
    } catch {
      toast.error(t("couldNotStart"));
    } finally {
      setPickingSlug(null);
    }
  };

  const builtIn = personas?.filter((persona) => persona.trust === "system");
  const custom = personas?.filter((persona) => persona.trust !== "system");

  const renderPersona = (persona: Persona) => (
    <button
      key={persona.id}
      className="flex w-full items-start gap-2.5 rounded-md border border-border px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      disabled={pickingSlug !== null}
      onClick={() => void handlePick(persona)}
      type="button"
    >
      <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">
            {pickingSlug === persona.id
              ? t("starting", { name: persona.name })
              : persona.name}
          </span>
          {persona.trust !== "system" ? (
            <span className="shrink-0 rounded-sm border border-border px-1.5 py-px text-[10px] font-normal uppercase tracking-wide text-muted-foreground">
              {t("custom")}
            </span>
          ) : null}
        </span>
        <span className="line-clamp-2 block text-xs text-muted-foreground">
          {persona.description}
        </span>
      </span>
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {parentTitle ? t("addSubagentTitle") : t("newAgentChatTitle")}
          </DialogTitle>
          <DialogDescription>
            {parentTitle
              ? t("subagentDescription", { title: parentTitle })
              : t("defaultDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto">
          {isLoading && !personas ? (
            <p className="text-xs text-muted-foreground">
              {t("loadingAgents")}
            </p>
          ) : null}
          {hasError ? (
            <p className="text-xs text-destructive">
              {t("couldNotLoadAgents")}
            </p>
          ) : null}
          {builtIn?.map(renderPersona)}
          {custom && custom.length > 0 ? (
            <p className="mt-2 px-0.5 text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              {t("yourAgentsLabel")}
            </p>
          ) : null}
          {custom?.map(renderPersona)}
        </div>
        <DialogFooter className="sm:justify-start">
          <Button onClick={onManage} size="sm" type="button" variant="ghost">
            <PenSquare className="size-3.5" />
            {t("manageAgents")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusDot({ status }: { status?: ChatItem["status"] }) {
  return (
    <span
      className={cn(
        "mt-1 h-1.5 w-1.5 shrink-0 rounded-full",
        status === "running"
          ? "bg-amber-500"
          : status === "attention"
            ? "bg-red-500"
            : "bg-emerald-500",
      )}
    />
  );
}

function ChatListRow({
  active,
  canArchive = true,
  item,
  nested = false,
  onAddSubagent,
  onArchive,
  onUnarchive,
  onDelete,
  onExport,
  onShare,
  onOpenInNewWindow,
  onOpenInPanel,
  onRename,
  onSetVisibility,
  onTogglePin,
  onOpen,
  onPrefetch,
  pinned = false,
  searchMatch,
  currentUserId,
  workspaceId,
  onToggleMemory,
  memoryOverrides,
}: {
  active: boolean;
  canArchive?: boolean;
  item: ChatItem;
  /** The signed-in user, to offer the per-chat memory toggle only on own chats. */
  currentUserId?: string | null;
  /** The workspace the chat lives in; needed to write the per-chat memory flag. */
  workspaceId?: string | null;
  /** The shared memory toggle action (optimistic, one write in flight per chat). */
  onToggleMemory?: (id: string, enabled: boolean) => Promise<boolean>;
  /** Per-chat memory values toggled this session; keeps this row in sync. */
  memoryOverrides?: Record<string, boolean>;
  /** Set on a pinned chat: the menu offers Unpin instead of Pin. */
  pinned?: boolean;
  /**
   * A search result: the matching message line (null for a title match) and
   * whether the chat is archived. Replaces the status line when either is set.
   */
  searchMatch?: { snippet: string | null; archived: boolean };
  onRename?: (id: string, title: string) => Promise<void>;
  onTogglePin?: (id: string, pinned: boolean) => Promise<void>;
  /** Downloads the chat as Markdown (a zip when it has images). */
  onExport?: (id: string) => Promise<void>;
  /** Opens the public-share dialog for this chat (not offered on nested rows). */
  onShare?: (id: string, title: string) => void;
  /** A sub-agent conversation rendered under its parent row. */
  nested?: boolean;
  onAddSubagent?: (id: string, title: string) => void;
  onArchive: (id: string) => Promise<void>;
  /** Set on an archived chat: brings it back to the main list. */
  onUnarchive?: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onOpenInNewWindow?: (id: string) => void;
  /** Opens a nested conversation beside its parent (parent id, child id). */
  onOpenInPanel?: (parentId: string, childId: string) => void;
  onSetVisibility?: (
    id: string,
    visibility: "private" | "workspace",
  ) => Promise<void>;
  onOpen: (id: string, title: string) => void;
  onPrefetch?: (id: string) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("dashboardNav");
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(item.title);
  const renameRequestedRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Select the whole title once the field is shown, so typing replaces it.
  useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);
  const status = item.status || "ready";
  const relativeUpdatedAt = formatShortRelativeTime(item.updatedAt, locale);
  const shared = isSharedChat(item);
  const parentThreadId = item.parentThreadId;
  // The assistant depends on its own conversations: the server refuses
  // deleting, archiving or re-scoping them, so they are not offered.
  const hostOwned = isHostOwnedChat(item);

  // The per-chat memory switch, offered only on the creator's own ordinary,
  // private chats. The label resolves through the shared overrides map and the
  // toggle goes through one shared action, so the sidebar menu, the search
  // results and the chat header never disagree. `canToggleThreadMemory` keeps
  // the surfaces' gating identical.
  const memoryEnabled = resolveThreadMemoryEnabled(item, memoryOverrides ?? {});
  const canToggleMemory =
    !nested &&
    Boolean(workspaceId) &&
    Boolean(onToggleMemory) &&
    canToggleThreadMemory(item, currentUserId);
  const [memoryPending, setMemoryPending] = useState(false);

  const handleToggleMemory = async () => {
    if (!onToggleMemory || memoryPending) return;
    const next = !memoryEnabled;
    setMemoryPending(true);
    try {
      const wrote = await onToggleMemory(item.id, next);
      // A call the in-flight guard skipped reports false: do not claim success.
      if (wrote) {
        toast.success(
          next ? t("chats.memoryOnToast") : t("chats.memoryOffToast"),
        );
      }
    } catch {
      toast.error(t("chats.memoryError"));
    } finally {
      setMemoryPending(false);
    }
  };

  const handleToggleVisibility = async () => {
    if (!onSetVisibility) return;
    try {
      await onSetVisibility(item.id, shared ? "private" : "workspace");
      toast.success(shared ? t("chats.nowPrivate") : t("chats.nowVisible"));
    } catch {
      toast.error(t("chats.visibilityError"));
    }
  };

  const handleArchive = async () => {
    try {
      await onArchive(item.id);
    } catch {
      toast.error(t("chats.archiveError"));
    }
  };

  const handleUnarchive = async () => {
    if (!onUnarchive) return;
    try {
      await onUnarchive(item.id);
    } catch {
      toast.error(t("chats.unarchiveError"));
    }
  };

  const handleTogglePin = async () => {
    if (!onTogglePin) return;
    try {
      await onTogglePin(item.id, !pinned);
    } catch (error) {
      toast.error(
        (error as { code?: unknown }).code === "PIN_LIMIT_REACHED"
          ? t("chats.pinLimit", { count: MAX_PINNED_THREADS })
          : t("chats.pinError"),
      );
    }
  };

  const startRename = () => {
    renameRequestedRef.current = true;
    setDraftTitle(item.title);
    setRenaming(true);
  };

  // Enter or leaving the field saves a changed title; Esc cancels.
  const commitRename = async () => {
    if (!renaming) return;
    setRenaming(false);
    const title = draftTitle.trim();
    if (!onRename || !title || title === item.title) return;
    try {
      await onRename(item.id, title);
    } catch {
      toast.error(t("chats.renameError"));
    }
  };

  if (renaming) {
    return (
      <SidebarMenuItem className={cn("relative px-2", nested && "pl-6")}>
        <SidebarInput
          ref={renameInputRef}
          autoFocus
          aria-label={t("chats.renameLabel")}
          className="h-8 text-[13px]"
          maxLength={200}
          value={draftTitle}
          onBlur={() => void commitRename()}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void commitRename();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setRenaming(false);
            }
          }}
        />
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem className={cn("relative px-2", nested && "pl-6")}>
      <button
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-auto w-full items-start gap-2 px-3 py-2 text-left text-sm leading-snug transition-colors",
          nested && "py-1.5",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground group-hover/menu-item:bg-sidebar-accent/60 group-hover/menu-item:text-sidebar-accent-foreground group-focus-within/menu-item:bg-sidebar-accent/60",
          menuOpen && !active && "bg-sidebar-accent/60",
        )}
        onClick={() => onOpen(item.id, item.title)}
        onFocus={() => onPrefetch?.(item.id)}
        onMouseEnter={() => onPrefetch?.(item.id)}
        type="button"
      >
        <StatusDot status={item.status} />
        {nested ? (
          <span
            aria-hidden="true"
            className="shrink-0 font-mono text-[11px] leading-4 text-muted-foreground/70"
          >
            ↳
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex w-full items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="relative flex min-w-0 items-center gap-2 pr-8">
                <span
                  className={cn(
                    "line-clamp-1 min-w-0 flex-1 font-medium leading-4.5",
                    nested ? "text-[12px]" : "text-[13px]",
                  )}
                >
                  {item.title}
                </span>
                {shared ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="shrink-0 text-muted-foreground">
                        {item.visibility === "public_link" ? (
                          <Link2 className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Users className="size-3.5" aria-hidden="true" />
                        )}
                        <span className="sr-only">
                          {item.visibility === "public_link"
                            ? t("chats.anyoneWithLink")
                            : t("chats.visibleToWorkspace")}
                        </span>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {item.visibility === "public_link"
                        ? t("chats.anyoneWithLink")
                        : t("chats.visibleToWorkspace")}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
              </div>
              {searchMatch && (searchMatch.snippet || searchMatch.archived) ? (
                <div className="mt-1 flex items-start gap-1.5 text-[11px] leading-4 text-muted-foreground">
                  {searchMatch.archived ? (
                    <span className="shrink-0 rounded-sm border border-sidebar-border px-1 text-[10px]">
                      {t("chats.archivedBadge")}
                    </span>
                  ) : null}
                  {searchMatch.snippet ? (
                    <span className="line-clamp-2 min-w-0">
                      {searchMatch.snippet}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-1.5 text-[10px] leading-4 text-muted-foreground/80">
                  <span>
                    {t("chats.sourceCount", { count: item.sourceCount })}
                  </span>
                  <span aria-hidden="true">|</span>
                  <span>{t(`chats.status.${status}`)}</span>
                  <span aria-hidden="true">|</span>
                  <span>{relativeUpdatedAt}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </button>

      <div
        className={cn(
          "absolute right-3 top-2 z-10 shrink-0 invisible opacity-0 pointer-events-none transition-opacity",
          "group-hover/menu-item:visible group-hover/menu-item:opacity-100 group-hover/menu-item:pointer-events-auto group-focus-within/menu-item:visible group-focus-within/menu-item:opacity-100 group-focus-within/menu-item:pointer-events-auto",
          menuOpen && "visible opacity-100 pointer-events-auto",
        )}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DropdownMenu onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              className="size-7 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:bg-sidebar-accent focus-visible:text-sidebar-accent-foreground aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground"
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <MoreHorizontal className="size-3.5" />
              <span className="sr-only">{t("chats.openActions")}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-52"
            onCloseAutoFocus={(event) => {
              // Keep focus in the rename field instead of the menu button.
              if (renameRequestedRef.current) {
                renameRequestedRef.current = false;
                event.preventDefault();
              }
            }}
          >
            {!nested && onRename ? (
              <DropdownMenuItem onSelect={startRename}>
                <Pencil className="size-4" />
                <span>{t("chats.rename")}</span>
              </DropdownMenuItem>
            ) : null}
            {!nested && onTogglePin ? (
              <DropdownMenuItem onSelect={() => void handleTogglePin()}>
                {pinned ? (
                  <PinOff className="size-4" />
                ) : (
                  <Pin className="size-4" />
                )}
                <span>{pinned ? t("chats.unpin") : t("chats.pin")}</span>
              </DropdownMenuItem>
            ) : null}
            {onExport ? (
              <DropdownMenuItem onSelect={() => void onExport(item.id)}>
                <Download className="size-4" />
                <span>{t("chats.export")}</span>
              </DropdownMenuItem>
            ) : null}
            {!nested && onShare && !hostOwned ? (
              <DropdownMenuItem onSelect={() => onShare(item.id, item.title)}>
                <Share className="size-4" />
                <span>{t("chats.share")}</span>
              </DropdownMenuItem>
            ) : null}
            {onSetVisibility && !hostOwned ? (
              <DropdownMenuItem onSelect={() => void handleToggleVisibility()}>
                {shared ? (
                  <>
                    <Lock className="size-4" />
                    <span>{t("chats.makePrivate")}</span>
                  </>
                ) : (
                  <>
                    <Users className="size-4" />
                    <span>{t("chats.makeVisible")}</span>
                  </>
                )}
              </DropdownMenuItem>
            ) : null}
            {canToggleMemory ? (
              <DropdownMenuItem
                disabled={memoryPending}
                onSelect={(event) => {
                  // Keep the menu open semantics simple: run the toggle without
                  // letting the select close-and-refocus race the request.
                  event.preventDefault();
                  void handleToggleMemory();
                }}
              >
                <Brain className="size-4" />
                <span>
                  {memoryEnabled ? t("chats.memoryOff") : t("chats.memoryOn")}
                </span>
              </DropdownMenuItem>
            ) : null}
            {!nested && onAddSubagent ? (
              <DropdownMenuItem
                onSelect={() => onAddSubagent(item.id, item.title)}
              >
                <Bot className="size-4" />
                <span>{t("chats.addSubagent")}</span>
              </DropdownMenuItem>
            ) : null}
            {nested && onOpenInPanel && parentThreadId ? (
              <DropdownMenuItem
                onSelect={() => onOpenInPanel(parentThreadId, item.id)}
              >
                <PanelRightOpen className="size-4" />
                <span>{t("chats.openBesideParent")}</span>
              </DropdownMenuItem>
            ) : null}
            {onOpenInNewWindow ? (
              <DropdownMenuItem onSelect={() => onOpenInNewWindow(item.id)}>
                <ExternalLink className="size-4" />
                <span>{t("chats.openInNewWindow")}</span>
              </DropdownMenuItem>
            ) : null}
            {canArchive && !hostOwned ? (
              <DropdownMenuItem onSelect={() => void handleArchive()}>
                <Archive className="size-4" />
                <span>{t("chats.archive")}</span>
              </DropdownMenuItem>
            ) : null}
            {onUnarchive && !hostOwned ? (
              <DropdownMenuItem onSelect={() => void handleUnarchive()}>
                <ArchiveRestore className="size-4" />
                <span>{t("chats.unarchive")}</span>
              </DropdownMenuItem>
            ) : null}
            {hostOwned ? null : (
              <DropdownMenuItem
                onSelect={() => setConfirmingDelete(true)}
                variant="destructive"
              >
                <Trash2 className="size-4" />
                <span>{t("chats.delete")}</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DeleteChatDialog
        open={confirmingDelete}
        title={item.title}
        onOpenChange={setConfirmingDelete}
        onConfirm={() => onDelete(item.id)}
      />
    </SidebarMenuItem>
  );
}

function ChatList({
  search,
  searchOpen,
  onToggleSearch,
  onSearchChange,
  headerActions,
  titlebar = false,
  belowHeader = null,
  activeId,
  hasMore = false,
  isLoadingMore = false,
  privateChats,
  sharedChats,
  archivedChats,
  hasMoreArchived = false,
  isLoadingArchived = false,
  onLoadMore,
  onLoadArchived,
  onLoadMoreArchived,
  onAddSubagent,
  onArchive,
  onUnarchive,
  onClearPrivate,
  onClearArchived,
  onDelete,
  onExport,
  onShare,
  onOpenInNewWindow,
  onOpenInPanel,
  onRename,
  onSetVisibility,
  onTogglePin,
  onOpen,
  onPrefetch,
  pinnedIds = [],
  searchState,
  currentUserId,
  workspaceId,
  onToggleMemory,
  memoryOverrides,
}: {
  /** The viewer's pinned chats, newest pin first. */
  pinnedIds?: readonly string[];
  /** Server search results; while active they replace the list. */
  searchState?: ChatSearchState;
  /** The signed-in user, forwarded so a row can offer the memory toggle. */
  currentUserId?: string | null;
  /** The active workspace, forwarded to write a chat's memory flag. */
  workspaceId?: string | null;
  /** The shared memory toggle action, forwarded to each row. */
  onToggleMemory?: (id: string, enabled: boolean) => Promise<boolean>;
  /** Per-chat memory values toggled this session, so rows stay in sync. */
  memoryOverrides?: Record<string, boolean>;
  onRename?: (id: string, title: string) => Promise<void>;
  onTogglePin?: (id: string, pinned: boolean) => Promise<void>;
  onExport?: (id: string) => Promise<void>;
  /** Opens the public-share dialog for this chat (not offered on nested rows). */
  onShare?: (id: string, title: string) => void;
  search: string;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onSearchChange: (value: string) => void;
  headerActions: ReactNode;
  /**
   * The macOS client: this row is the window's titlebar row beside the
   * traffic lights, so it holds only the icon actions, at the chat header's
   * height, and drags the window by its blank space.
   */
  titlebar?: boolean;
  /** Rendered between the header row and the search field. */
  belowHeader?: ReactNode;
  activeId?: string;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  privateChats: ChatItem[];
  sharedChats: ChatItem[];
  archivedChats: ChatItem[];
  hasMoreArchived?: boolean;
  isLoadingArchived?: boolean;
  onLoadMore?: () => void;
  /** Called while the archived list is shown; loads it once per workspace. */
  onLoadArchived?: () => Promise<void>;
  onLoadMoreArchived?: () => Promise<void>;
  onAddSubagent?: (id: string, title: string) => void;
  onArchive: (id: string) => Promise<void>;
  onUnarchive?: (id: string) => Promise<void>;
  onOpenInNewWindow?: (id: string) => void;
  /** Opens a nested conversation beside its parent (parent id, child id). */
  onOpenInPanel?: (parentId: string, childId: string) => void;
  onClearPrivate: () => Promise<void>;
  onClearArchived: () => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onSetVisibility?: (
    id: string,
    visibility: "private" | "workspace",
  ) => Promise<void>;
  onOpen: (id: string, title: string) => void;
  onPrefetch?: (id: string) => void;
}) {
  const t = useTranslations("dashboardNav");
  const [isClearing, setIsClearing] = useState(false);
  const [filter, setFilter] = useState<SidebarChatFilter>("all");
  const isArchived = filter === "archived";
  const searching = Boolean(searchState?.active);
  const { pinned: pinnedItems, rest: items } = useMemo(
    () =>
      splitPinnedChats(
        getSidebarChatItems({
          privateChats,
          sharedChats,
          archivedChats,
          filter,
        }).filter(
          (item) =>
            // Without server search, fall back to filtering loaded titles.
            searchState ||
            item.title.toLowerCase().includes(search.trim().toLowerCase()),
        ),
        pinnedIds,
        filter,
      ),
    [
      privateChats,
      sharedChats,
      archivedChats,
      filter,
      search,
      searchState,
      pinnedIds,
    ],
  );
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const canLoadMore = isArchived ? hasMoreArchived : hasMore;
  const loadingMore = isArchived ? isLoadingArchived : isLoadingMore;
  const loadMore = isArchived
    ? onLoadMoreArchived
      ? () => void onLoadMoreArchived()
      : undefined
    : onLoadMore;

  // Archived chats are fetched the first time the list is shown, and again
  // in another workspace (the loader changes with the workspace).
  useEffect(() => {
    if (isArchived && onLoadArchived) void onLoadArchived();
  }, [isArchived, onLoadArchived]);
  // Clear actions keep their original scope, regardless of the visible subset.
  const onClear = search.trim()
    ? undefined
    : isArchived
      ? onClearArchived
      : filter === "private"
        ? onClearPrivate
        : undefined;
  const clearItems = isArchived ? archivedChats : privateChats;
  const clearTitle = isArchived
    ? t("chats.clearScope.archived")
    : t("chats.clearScope.private");
  const filterLabel =
    filter === "shared"
      ? t("chats.shared")
      : filter === "archived"
        ? t("chats.archived")
        : filter === "scheduled"
          ? t("chats.scheduled")
          : filter === "assistant"
            ? t("chats.assistant")
            : t("chats.private");

  const renderChat = (item: ChatItem) => (
    <Fragment key={item.id}>
      <ChatListRow
        active={item.id === activeId}
        canArchive={!isArchived}
        item={item}
        pinned={pinnedSet.has(item.id)}
        onAddSubagent={isArchived ? undefined : onAddSubagent}
        onArchive={onArchive}
        onUnarchive={isArchived ? onUnarchive : undefined}
        onDelete={onDelete}
        onExport={onExport}
        onShare={onShare}
        onOpenInNewWindow={onOpenInNewWindow}
        onRename={isArchived ? undefined : onRename}
        onSetVisibility={isArchived ? undefined : onSetVisibility}
        onTogglePin={isArchived ? undefined : onTogglePin}
        onOpen={onOpen}
        onPrefetch={onPrefetch}
        currentUserId={currentUserId}
        workspaceId={workspaceId}
        onToggleMemory={onToggleMemory}
        memoryOverrides={memoryOverrides}
      />
      {/* One visible level: a chat's sub-agent conversations follow it. */}
      {item.children?.map((child) => (
        <ChatListRow
          key={child.id}
          active={child.id === activeId}
          // A sub-agent chat is archived with its parent.
          canArchive={false}
          item={child}
          nested
          onArchive={onArchive}
          onDelete={onDelete}
          onExport={onExport}
          onOpenInNewWindow={onOpenInNewWindow}
          onOpenInPanel={onOpenInPanel}
          onSetVisibility={isArchived ? undefined : onSetVisibility}
          onOpen={onOpen}
          onPrefetch={onPrefetch}
        />
      ))}
    </Fragment>
  );

  const handleClear = async () => {
    if (!onClear || isClearing) return;

    setIsClearing(true);
    try {
      await onClear();
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <>
      <div
        data-desktop-drag-region={titlebar ? "" : undefined}
        className={cn(
          "group/section-label flex shrink-0 items-center gap-1",
          titlebar
            ? "h-14 select-none border-b border-sidebar-border pl-7 pr-3"
            : "px-3 py-2",
        )}
      >
        <span
          className={cn(
            "flex-1",
            titlebar
              ? "sr-only"
              : "text-[10px] uppercase tracking-[0.16em] text-muted-foreground",
          )}
        >
          {t("chats.heading")}
        </span>
        {titlebar ? <span aria-hidden="true" className="flex-1" /> : null}
        {headerActions}
        {onClear && clearItems.length > 0 ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button
                className="invisible size-5 pointer-events-none text-destructive opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:visible focus-visible:pointer-events-auto focus-visible:bg-destructive/10 focus-visible:text-destructive focus-visible:opacity-100 group-hover/section-label:visible group-hover/section-label:pointer-events-auto group-hover/section-label:opacity-100 group-focus-within/section-label:visible group-focus-within/section-label:pointer-events-auto group-focus-within/section-label:opacity-100"
                size="icon-xs"
                title={t("chats.clearAll", { scope: clearTitle })}
                type="button"
                variant="destructive"
              >
                <Trash2 className="size-3" />
                <span className="sr-only">
                  {t("chats.clearAll", { scope: clearTitle })}
                </span>
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {t("chats.clearConfirmTitle", { scope: clearTitle })}
                </DialogTitle>
                <DialogDescription>
                  {t("chats.clearConfirmDescription", {
                    count: clearItems.length,
                    scope: clearTitle,
                  })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {t("common.cancel")}
                  </Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button
                    disabled={isClearing}
                    onClick={() => void handleClear()}
                    type="button"
                    variant="destructive"
                  >
                    {isClearing
                      ? t("chats.clearing")
                      : t("chats.clearAllButton")}
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null}
        {filter !== "all" ? (
          <Button
            className="h-6 gap-1 rounded px-1.5 text-[11px]"
            onClick={() => setFilter("all")}
            size="xs"
            type="button"
            variant="secondary"
            aria-label={t("chats.clearFilter", { filter: filterLabel })}
          >
            {filterLabel}
            <X className="size-3" />
          </Button>
        ) : null}
        <Button
          className="text-muted-foreground"
          variant="ghost"
          size={titlebar ? "icon-sm" : "icon-xs"}
          type="button"
          title={t("chats.searchAll")}
          aria-label={t("chats.searchAll")}
          aria-expanded={searchOpen}
          onClick={onToggleSearch}
        >
          <Search className={titlebar ? "size-4" : "size-3.5"} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className={cn(
                "text-muted-foreground",
                filter !== "all" &&
                  "bg-sidebar-accent text-sidebar-accent-foreground",
              )}
              size={titlebar ? "icon-sm" : "icon-xs"}
              type="button"
              variant="ghost"
              title={t("chats.filter")}
              aria-label={t("chats.filter")}
            >
              <ListFilter className={titlebar ? "size-4" : "size-3.5"} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t("chats.filter")}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={filter}
              onValueChange={(value) => {
                if (
                  value === "all" ||
                  value === "shared" ||
                  value === "private" ||
                  value === "scheduled" ||
                  value === "assistant" ||
                  value === "archived"
                ) {
                  setFilter(value);
                }
              }}
            >
              <DropdownMenuRadioItem value="all">
                <MessagesSquare className="size-4" />
                {t("chats.all")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="shared">
                <Users className="size-4" />
                {t("chats.shared")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="private">
                <Lock className="size-4" />
                {t("chats.private")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="scheduled">
                <CalendarClock className="size-4" />
                {t("chats.scheduled")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="assistant">
                <ConciergeBell className="size-4" />
                {t("chats.assistant")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="archived">
                <Archive className="size-4" />
                {t("chats.archived")}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {belowHeader}
      {searchOpen && (
        <div className="shrink-0 px-3 pb-2">
          <SidebarInput
            autoFocus
            aria-label={t("chats.searchAll")}
            className="h-8 text-xs"
            placeholder={t("chats.searchPlaceholder")}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </div>
      )}
      <SidebarContent key={filter} className="min-h-0 overflow-y-auto">
        {searching && searchState ? (
          <SidebarGroup className="px-0 pt-0">
            <SidebarGroupContent>
              <SidebarMenu className="gap-1 py-0.5">
                {searchState.results.map((result) => (
                  <ChatListRow
                    key={result.thread.id}
                    active={result.thread.id === activeId}
                    canArchive={false}
                    item={mapThreadToChatItem(result.thread)}
                    searchMatch={{
                      snippet:
                        result.match.kind === "message"
                          ? result.match.snippet
                          : null,
                      archived: result.archived,
                    }}
                    onArchive={onArchive}
                    onDelete={async (id) => {
                      await onDelete(id);
                      searchState.removeResult(id);
                    }}
                    onExport={onExport}
                    onShare={onShare}
                    onOpenInNewWindow={onOpenInNewWindow}
                    onOpen={onOpen}
                    onPrefetch={onPrefetch}
                    currentUserId={currentUserId}
                    workspaceId={workspaceId}
                    // On success, patch the search snapshot so the row keeps the
                    // new value once chat-state drops its in-flight override.
                    onToggleMemory={
                      onToggleMemory
                        ? async (id, enabled) => {
                            const wrote = await onToggleMemory(id, enabled);
                            if (wrote)
                              searchState.updateResultMemory(id, enabled);
                            return wrote;
                          }
                        : undefined
                    }
                    memoryOverrides={memoryOverrides}
                  />
                ))}
              </SidebarMenu>
              {searchState.results.length === 0 ? (
                <p
                  className="px-3 py-4 text-xs text-muted-foreground"
                  role="status"
                >
                  {searchState.loading
                    ? t("chats.searching")
                    : searchState.failed
                      ? t("chats.searchError")
                      : t("chats.searchEmpty")}
                </p>
              ) : null}
            </SidebarGroupContent>
          </SidebarGroup>
        ) : (
          <>
            {pinnedItems.length > 0 ? (
              <SidebarGroup className="px-0 pt-0">
                <p className="px-5 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("chats.pinned")}
                </p>
                <SidebarGroupContent>
                  <SidebarMenu className="gap-1 py-0.5">
                    {pinnedItems.map(renderChat)}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ) : null}
            <SidebarGroup className="px-0 pt-0">
              <SidebarGroupContent>
                <SidebarMenu className="gap-1 py-0.5">
                  {items.map(renderChat)}
                </SidebarMenu>
                {items.length === 0 && pinnedItems.length === 0 ? (
                  <p
                    className="px-3 py-4 text-xs text-muted-foreground"
                    role="status"
                  >
                    {loadingMore
                      ? t("chats.loadingChats")
                      : canLoadMore
                        ? t("chats.noMatching")
                        : filter !== "all"
                          ? t(`chats.filterEmpty.${filter}`)
                          : t("chats.noneYet")}
                  </p>
                ) : null}
                {canLoadMore && loadMore ? (
                  <div className="px-3 py-1.5">
                    <Button
                      className="h-auto w-full justify-center px-0 py-1 text-[11px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                      disabled={loadingMore}
                      onClick={loadMore}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      {loadingMore ? t("chats.loading") : t("chats.loadMore")}
                    </Button>
                  </div>
                ) : null}
              </SidebarGroupContent>
            </SidebarGroup>
          </>
        )}
      </SidebarContent>
    </>
  );
}

export function DashboardSidebarChatPanel({
  brand,
  desktopTitlebar = false,
  heading,
  navigation,
  footer,
  showCreateChat = true,
  search,
  onSearchChange,
  archivedChats,
  hasMoreArchivedChats,
  isLoadingArchivedChats,
  activeChatId,
  onArchiveChat,
  onUnarchiveChat,
  onRenameChat,
  onTogglePinChat,
  pinnedChatIds,
  onLoadArchivedChats,
  onLoadMoreArchivedChats,
  onClearArchivedChats,
  onClearPrivateChats,
  onCreateAgentChat,
  onCreateChat,
  onDeleteChat,
  onSetChatVisibility,
  onToggleChatMemory,
  memoryOverrides,
  onLoadMoreChats,
  onOpenMembers,
  onOpenChat,
  onOpenChatInNewWindow,
  onOpenChatInPanel,
  onPrefetchChat,
  onCreateWorkspace,
  onRenameWorkspace,
  hasMorePrivateChats,
  isLoadingPrivateChats,
  privateChats,
  sharedChats,
  workspaceId,
  workspaces,
  onWorkspaceChange,
  workspaceName,
}: {
  brand?: ReactNode;
  heading: ReactNode;
  desktopTitlebar?: boolean;
  navigation: ReactNode;
  footer: ReactNode;
  /** The PC rail carries New chat, so its column leaves it out. */
  showCreateChat?: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  archivedChats: ChatItem[];
  hasMoreArchivedChats: boolean;
  isLoadingArchivedChats: boolean;
  activeChatId: string;
  onArchiveChat: (id: string) => Promise<void>;
  onUnarchiveChat: (id: string) => Promise<void>;
  onRenameChat: (id: string, title: string) => Promise<void>;
  onTogglePinChat: (id: string, pinned: boolean) => Promise<void>;
  /** The viewer's pinned chats, newest pin first. */
  pinnedChatIds: readonly string[];
  onLoadArchivedChats: () => Promise<void>;
  onLoadMoreArchivedChats: () => Promise<void>;
  onClearArchivedChats: () => Promise<void>;
  onClearPrivateChats: () => Promise<void>;
  /** Starts a persona-owned thread, nested under `parentThreadId` when set. */
  onCreateAgentChat: (input: {
    personaId: string;
    parentThreadId: string | null;
  }) => Promise<void>;
  onCreateChat: () => void;
  onDeleteChat: (id: string) => Promise<void>;
  onSetChatVisibility: (
    id: string,
    visibility: "private" | "workspace",
  ) => Promise<void>;
  onToggleChatMemory?: (id: string, enabled: boolean) => Promise<boolean>;
  /** Per-chat memory values toggled this session, by thread id. */
  memoryOverrides?: Record<string, boolean>;
  onLoadMoreChats: () => void;
  onOpenMembers?: () => void;
  onOpenChat: (id: string, title: string) => void;
  onOpenChatInNewWindow: (id: string) => void;
  /** Opens a nested conversation beside its parent (parent id, child id). */
  onOpenChatInPanel: (parentId: string, childId: string) => void;
  onPrefetchChat?: (id: string) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  onRenameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  hasMorePrivateChats: boolean;
  isLoadingPrivateChats: boolean;
  privateChats: ChatItem[];
  sharedChats: ChatItem[];
  workspaceId: string | null;
  workspaces: Array<{ id: string; name: string }>;
  onWorkspaceChange: (workspaceId: string) => void;
  workspaceName: string;
}) {
  const t = useTranslations("dashboardNav");
  const { data: sidebarSession } = authClient.useSession();
  const currentUserId = sidebarSession?.user?.id ?? null;
  const [chatListResetKey, setChatListResetKey] = useState(0);

  const [searchOpen, setSearchOpen] = useState(false);
  const searchChats = useCallback(
    (q: string) =>
      workspaceId
        ? contentClient.searchThreads(workspaceId, { q })
        : Promise.resolve({ items: [] }),
    [workspaceId],
  );
  const searchState = useChatSearch(search, searchChats);
  const exportChat = useChatExport(workspaceId);
  const [shareChat, setShareChat] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [personaPicker, setPersonaPicker] = useState<{
    parentThreadId: string | null;
    parentTitle: string | null;
  } | null>(null);
  const openSubagentPicker = (id: string, title: string) =>
    setPersonaPicker({ parentThreadId: id, parentTitle: title });
  // The manager opens on top of the picker; when it closes, the picker
  // refetches so a freshly authored agent is immediately selectable.
  const [personaManagerOpen, setPersonaManagerOpen] = useState(false);
  const [personaRefreshToken, setPersonaRefreshToken] = useState(0);

  const workspaceRow = (
    <>
      <div className="min-w-0 flex-1">
        <WorkspaceSwitcher
          activeWorkspace={workspaceName}
          workspaceId={workspaceId}
          workspaces={workspaces}
          onCreateWorkspace={onCreateWorkspace}
          onRenameWorkspace={onRenameWorkspace}
          onWorkspaceChange={onWorkspaceChange}
        />
      </div>
      {heading}
    </>
  );
  // In the macOS client's titlebar row the list actions match the chat
  // header's controls instead of the small section-label ones.
  const actionSize = desktopTitlebar ? "icon-sm" : "icon-xs";
  const actionIcon = desktopTitlebar ? "size-4" : "size-3";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SidebarHeader className="shrink-0 gap-0 px-3 pb-0 pt-0">
        {brand}
        {/* The PC client hides the brand and its traffic lights reach into
            this column's first row. Text beside them reads badly, so there
            the first row holds the list's icon actions and the workspace
            switcher follows it (see ChatList's titlebar row). */}
        {desktopTitlebar ? null : (
          <div
            className={cn("flex min-w-0 items-center gap-1", "h-12 sm:h-14")}
          >
            {workspaceRow}
          </div>
        )}
        {showCreateChat ? (
          <div className="flex items-center gap-1">
            <Button
              className="h-9 flex-1 justify-start gap-2 rounded-lg px-3 text-sm font-medium"
              variant="ghost"
              onClick={() => {
                setChatListResetKey((value) => value + 1);
                onCreateChat();
              }}
              size="xs"
              type="button"
            >
              <PenSquare className="size-4 text-muted-foreground" />
              {t("sidebar.newChat")}
            </Button>
          </div>
        ) : null}
      </SidebarHeader>
      {navigation}
      <ChatList
        key={`${workspaceId}-${chatListResetKey}`}
        search={search}
        searchOpen={searchOpen || Boolean(search)}
        onToggleSearch={() => {
          setSearchOpen((value) => !value);
          onSearchChange("");
        }}
        onSearchChange={onSearchChange}
        titlebar={desktopTitlebar}
        belowHeader={
          desktopTitlebar ? (
            <div className="flex h-12 min-w-0 shrink-0 items-center gap-1 px-3">
              {workspaceRow}
            </div>
          ) : null
        }
        headerActions={
          <>
            <Button
              className={cn(desktopTitlebar && "text-muted-foreground")}
              onClick={() =>
                setPersonaPicker({ parentThreadId: null, parentTitle: null })
              }
              size={actionSize}
              title={t("sidebar.newAgentChat")}
              type="button"
              variant="ghost"
            >
              <Bot className={actionIcon} />
              <span className="sr-only">{t("sidebar.newAgentChat")}</span>
            </Button>
            <Button
              className={cn(desktopTitlebar && "text-muted-foreground")}
              onClick={onOpenMembers}
              size={actionSize}
              title={t("sidebar.inviteManageMembers")}
              type="button"
              variant="ghost"
            >
              <Share2 className={actionIcon} />
              <span className="sr-only">
                {t("sidebar.inviteManageMembers")}
              </span>
            </Button>
          </>
        }
        activeId={activeChatId}
        hasMore={hasMorePrivateChats}
        isLoadingMore={isLoadingPrivateChats}
        privateChats={privateChats}
        sharedChats={sharedChats}
        archivedChats={archivedChats}
        hasMoreArchived={hasMoreArchivedChats}
        isLoadingArchived={isLoadingArchivedChats}
        onLoadMore={onLoadMoreChats}
        onLoadArchived={onLoadArchivedChats}
        onLoadMoreArchived={onLoadMoreArchivedChats}
        onAddSubagent={openSubagentPicker}
        onArchive={onArchiveChat}
        onUnarchive={onUnarchiveChat}
        onRename={onRenameChat}
        onTogglePin={onTogglePinChat}
        onExport={exportChat}
        onShare={(id, title) => setShareChat({ id, title })}
        pinnedIds={pinnedChatIds}
        searchState={searchState}
        onOpenInNewWindow={onOpenChatInNewWindow}
        onOpenInPanel={onOpenChatInPanel}
        onClearPrivate={onClearPrivateChats}
        onClearArchived={onClearArchivedChats}
        onDelete={onDeleteChat}
        onSetVisibility={onSetChatVisibility}
        onOpen={onOpenChat}
        onPrefetch={onPrefetchChat}
        currentUserId={currentUserId}
        workspaceId={workspaceId}
        onToggleMemory={onToggleChatMemory}
        memoryOverrides={memoryOverrides}
      />

      <PersonaPickerDialog
        onManage={() => setPersonaManagerOpen(true)}
        onOpenChange={(open) => {
          if (!open) setPersonaPicker(null);
        }}
        onPick={(personaId) =>
          onCreateAgentChat({
            personaId,
            parentThreadId: personaPicker?.parentThreadId ?? null,
          })
        }
        open={personaPicker !== null}
        parentTitle={personaPicker?.parentTitle ?? null}
        refreshToken={personaRefreshToken}
        workspaceId={workspaceId}
      />
      {workspaceId ? (
        <ShareChatDialog
          chatId={shareChat?.id ?? ""}
          chatTitle={shareChat?.title ?? ""}
          onOpenChange={(open) => {
            if (!open) setShareChat(null);
          }}
          open={shareChat !== null}
          workspaceId={workspaceId}
        />
      ) : null}
      <DashboardPersonaManager
        onChanged={() => setPersonaRefreshToken((value) => value + 1)}
        onOpenChange={setPersonaManagerOpen}
        open={personaManagerOpen}
        workspaceId={workspaceId}
      />

      {footer}
    </div>
  );
}
