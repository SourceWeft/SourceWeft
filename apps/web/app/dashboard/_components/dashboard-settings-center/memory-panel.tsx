"use client";

import * as React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Brain, Link2, Pencil, Plus, Trash2 } from "lucide-react";
import {
  MEMORY_LIMITS,
  type Memory,
  type MemoryListResponse,
  type MemoryOrigin,
  type MemoryScope,
} from "@sourceweft/contracts/memory";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Switch } from "@sourceweft/ui-web/components/ui/switch";
import { Textarea } from "@sourceweft/ui-web/components/ui/textarea";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import { toast } from "sonner";
import { authClient } from "../../../../lib/auth-client";
import { memoryClient } from "../../../../lib/sdk";
import {
  useUpdateUserSettings,
  useUserSettings,
} from "../../../../lib/user-settings";
import { ensureDashboardWorkspace } from "../../../../lib/dashboard-workspace-bootstrap";
import { resolveBillingTeamId } from "./organization-selection";
import type { BillingOrg } from "./types";

const SCOPES: MemoryScope[] = ["user", "workspace"];

/** Code-point length, matching the server's per-scope character budget. */
function contentLength(content: string) {
  return [...content].length;
}

/** Whether a scope has reached its item or character limit. */
function scopeIsFull(entries: Memory[], scope: MemoryScope) {
  const limits = MEMORY_LIMITS[scope];
  const chars = entries.reduce((sum, m) => sum + contentLength(m.content), 0);
  return entries.length >= limits.maxItems || chars >= limits.maxTotalChars;
}

function originLabelKey(origin: MemoryOrigin) {
  return `memory.origin.${origin}` as const;
}

/**
 * One memory, in view or inline-edit mode. Editing changes the content and the
 * scope together; the scope move is validated against the destination's limits
 * on the server, so a move into a full scope comes back as an error toast.
 */
function MemoryRow({
  entry,
  busy,
  onEdit,
  onDelete,
  t,
}: {
  entry: Memory;
  busy: boolean;
  onEdit: (id: string, content: string, scope: MemoryScope) => Promise<void>;
  onDelete: (entry: Memory) => Promise<void>;
  t: ReturnType<typeof useTranslations>;
}) {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(entry.content);
  const [draftScope, setDraftScope] = React.useState<MemoryScope>(entry.scope);

  React.useEffect(() => {
    if (!editing) {
      setDraft(entry.content);
      setDraftScope(entry.scope);
    }
  }, [editing, entry.content, entry.scope]);

  const save = async () => {
    const next = draft.trim();
    if (!next) return;
    await onEdit(entry.id, next, draftScope);
    setEditing(false);
  };

  if (editing) {
    return (
      <li
        className="space-y-2 rounded-lg border border-border bg-card p-3"
        data-testid="memory-row"
      >
        <Textarea
          aria-label={t("memory.editLabel")}
          className="text-sm"
          disabled={busy}
          maxLength={MEMORY_LIMITS.contentMaxChars}
          onChange={(event) => setDraft(event.target.value)}
          rows={2}
          value={draft}
        />
        <div className="flex items-center justify-between gap-2">
          <div className="relative">
            <select
              aria-label={t("memory.scopeLabel")}
              className="h-8 cursor-pointer rounded-md border border-border bg-background pl-2.5 pr-7 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              disabled={busy}
              onChange={(event) =>
                setDraftScope(event.target.value as MemoryScope)
              }
              value={draftScope}
            >
              {SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {t(`memory.scope.${scope}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <Button
              className="h-8 px-3 text-xs"
              disabled={busy}
              onClick={() => setEditing(false)}
              type="button"
              variant="ghost"
            >
              {t("memory.cancel")}
            </Button>
            <Button
              className="h-8 px-3 text-xs"
              disabled={busy || draft.trim().length === 0}
              onClick={() => void save()}
              type="button"
            >
              {t("memory.save")}
            </Button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li
      className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-3"
      data-testid="memory-row"
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm text-foreground">{entry.content}</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span className="rounded-full bg-muted px-1.5 py-0.5">
            {t(originLabelKey(entry.origin))}
          </span>
          {entry.sourceThreadId ? (
            <Link
              className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
              href={`/dashboard/chat/${entry.sourceThreadId}`}
            >
              <Link2 className="h-3 w-3" />
              {t("memory.fromChat")}
            </Link>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label={t("memory.edit")}
          className="size-8 text-muted-foreground"
          disabled={busy}
          onClick={() => setEditing(true)}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
        <Button
          aria-label={t("memory.delete")}
          className="size-8 text-muted-foreground hover:text-destructive"
          disabled={busy}
          onClick={() => void onDelete(entry)}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </li>
  );
}

/** A scope's list, its "memory full" notice, and its add control. */
function ScopeSection({
  scope,
  entries,
  disabled,
  busy,
  onAdd,
  onEdit,
  onDelete,
  t,
}: {
  scope: MemoryScope;
  entries: Memory[];
  disabled: boolean;
  busy: boolean;
  onAdd: (content: string, scope: MemoryScope) => Promise<void>;
  onEdit: (id: string, content: string, scope: MemoryScope) => Promise<void>;
  onDelete: (entry: Memory) => Promise<void>;
  t: ReturnType<typeof useTranslations>;
}) {
  const [adding, setAdding] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const full = scopeIsFull(entries, scope);

  const save = async () => {
    const next = draft.trim();
    if (!next) return;
    await onAdd(next, scope);
    setDraft("");
    setAdding(false);
  };

  return (
    <section className="space-y-2" data-testid={`memory-scope-${scope}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">
          {t(`memory.scope.${scope}`)}
        </h3>
        {full ? (
          <span
            className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-400"
            data-testid={`memory-full-${scope}`}
          >
            {t("memory.full")}
          </span>
        ) : null}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t(`memory.scope.${scope}Hint`)}
      </p>

      {entries.length > 0 ? (
        <ul className="space-y-2">
          {entries.map((entry) => (
            <MemoryRow
              busy={busy}
              entry={entry}
              key={entry.id}
              onDelete={onDelete}
              onEdit={onEdit}
              t={t}
            />
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          {t("memory.scopeEmpty")}
        </p>
      )}

      {adding ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <Textarea
            aria-label={t("memory.newLabel")}
            className="text-sm"
            disabled={busy}
            maxLength={MEMORY_LIMITS.contentMaxChars}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("memory.newPlaceholder")}
            rows={2}
            value={draft}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              className="h-8 px-3 text-xs"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setDraft("");
              }}
              type="button"
              variant="ghost"
            >
              {t("memory.cancel")}
            </Button>
            <Button
              className="h-8 px-3 text-xs"
              data-testid={`memory-save-${scope}`}
              disabled={busy || draft.trim().length === 0}
              onClick={() => void save()}
              type="button"
            >
              {t("memory.save")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          className="h-8 px-3 text-xs"
          data-testid={`memory-add-${scope}`}
          disabled={disabled || busy || full}
          onClick={() => setAdding(true)}
          type="button"
          variant="outline"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("memory.add")}
        </Button>
      )}
    </section>
  );
}

/**
 * The signed-in person's long-term memories, seen from one workspace: the two
 * scopes (follows-you-everywhere and this-workspace-only), the master switch,
 * and the controls to add, edit, re-scope, delete (with undo) and clear them.
 * Memories are the model's notes about the person, so this surface is the one
 * place to read exactly what is stored and remove any of it.
 */
export function MemoryPanelContent({
  workspaceId,
}: {
  workspaceId: string | null;
}) {
  const t = useTranslations("dashboardSettings");
  const { data: settings } = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  const enabled = settings?.settings.memory.enabled ?? true;

  const [data, setData] = React.useState<MemoryListResponse | null>(null);
  const [loading, setLoading] = React.useState(Boolean(workspaceId));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirmingClear, setConfirmingClear] = React.useState(false);

  const reload = React.useCallback(async () => {
    if (!workspaceId) return;
    const response = await memoryClient.list(workspaceId);
    setData(response);
  }, [workspaceId]);

  React.useEffect(() => {
    let cancelled = false;
    // Drop the previous workspace's entries up front, so switching workspace
    // never flashes another workspace's memories while the new list loads.
    setData(null);
    setError(null);
    if (!workspaceId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    memoryClient
      .list(workspaceId)
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(
            cause instanceof Error ? cause.message : t("memory.loadError"),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, t]);

  async function handleToggleEnabled(next: boolean) {
    try {
      await updateSettings({ memory: { enabled: next } });
    } catch {
      toast.error(t("memory.saveError"));
    }
  }

  async function handleAdd(content: string, scope: MemoryScope) {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await memoryClient.create(workspaceId, { content, scope });
      await reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("memory.addError"));
    } finally {
      setBusy(false);
    }
  }

  async function handleEdit(
    id: string,
    content: string,
    scope: MemoryScope,
  ) {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await memoryClient.update(workspaceId, id, { content, scope });
      await reload();
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : t("memory.saveError"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(entry: Memory) {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await memoryClient.remove(workspaceId, entry.id);
      await reload();
      toast.success(t("memory.deletedToast"), {
        action: {
          label: t("memory.undo"),
          onClick: () => {
            void (async () => {
              try {
                await memoryClient.restore(workspaceId, entry.id);
                await reload();
              } catch (cause) {
                toast.error(
                  cause instanceof Error
                    ? cause.message
                    : t("memory.restoreError"),
                );
              }
            })();
          },
        },
      });
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : t("memory.deleteError"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleClear() {
    if (!workspaceId) return;
    setBusy(true);
    try {
      await memoryClient.clear(workspaceId);
      await reload();
      toast.success(t("memory.clearedToast"));
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : t("memory.clearError"),
      );
    } finally {
      setBusy(false);
      setConfirmingClear(false);
    }
  }

  const hasEntries =
    (data?.user.length ?? 0) > 0 || (data?.workspace.length ?? 0) > 0;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-semibold text-foreground in-data-[settings-surface=page]:hidden">
          {t("memory.title")}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("memory.description")}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("memory.sharingNote")}
        </p>
      </div>

      <label className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-3">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">
            {t("memory.enabledLabel")}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t("memory.enabledHint")}
          </span>
        </span>
        <Switch
          checked={enabled}
          data-testid="memory-master-switch"
          onCheckedChange={(checked) => void handleToggleEnabled(checked)}
        />
      </label>

      {data?.autoExtractAvailable ? (
        <label className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">
              {t("memory.autoLabel")}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {t("memory.autoHint")}
            </span>
          </span>
          <Switch
            checked={settings?.settings.memory.autoExtract ?? true}
            data-testid="memory-auto-switch"
            disabled={!enabled}
            onCheckedChange={(checked) =>
              void updateSettings({ memory: { autoExtract: checked } }).catch(
                () => toast.error(t("memory.saveError")),
              )
            }
          />
        </label>
      ) : null}

      {!workspaceId ? (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-4">
          <Brain className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p className="text-xs text-muted-foreground">
            {t("memory.noWorkspace")}
          </p>
        </div>
      ) : loading ? (
        <p className="text-xs text-muted-foreground">{t("memory.loading")}</p>
      ) : error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : data ? (
        <>
          {data.workspaceEnabled ? null : (
            <p className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
              {t("memory.workspaceDisabled")}
            </p>
          )}
          <ScopeSection
            busy={busy}
            disabled={!enabled}
            entries={data.user}
            onAdd={handleAdd}
            onDelete={handleDelete}
            onEdit={handleEdit}
            scope="user"
            t={t}
          />
          <ScopeSection
            busy={busy}
            disabled={!enabled}
            entries={data.workspace}
            onAdd={handleAdd}
            onDelete={handleDelete}
            onEdit={handleEdit}
            scope="workspace"
            t={t}
          />

          <div className="border-t border-border/60 pt-4">
            <Button
              className="h-8 px-3 text-xs"
              data-testid="memory-clear"
              disabled={busy || !hasEntries}
              onClick={() => setConfirmingClear(true)}
              type="button"
              variant="outline"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("memory.clear")}
            </Button>
          </div>
        </>
      ) : null}

      <Dialog onOpenChange={setConfirmingClear} open={confirmingClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("memory.clearConfirmTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("memory.clearConfirmBody")}
          </p>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("memory.cancel")}
              </Button>
            </DialogClose>
            <Button
              data-testid="memory-clear-confirm"
              disabled={busy}
              onClick={() => void handleClear()}
              type="button"
              variant="destructive"
            >
              {t("memory.clear")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * The workspace-level memory switch, for a workspace admin. It governs whether
 * long-term memory works at all for every member inside this workspace, which
 * is a container control separate from each member's own memory switch; so it
 * lives in the members dialog and is shown only when the viewer can manage the
 * workspace. The current value rides on the memory list's `workspaceEnabled`.
 */
export function WorkspaceMemoryAdminSwitch({
  workspaceId,
}: {
  workspaceId: string | null;
}) {
  const t = useTranslations("dashboardSettings");
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    setEnabled(null);
    if (!workspaceId) return;
    memoryClient
      .list(workspaceId)
      .then((response) => {
        if (!cancelled) setEnabled(response.workspaceEnabled);
      })
      .catch(() => {
        // Leave the switch out rather than guess a state the admin might flip
        // the wrong way.
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  if (!workspaceId || enabled === null) return null;

  async function handleToggle(next: boolean) {
    if (!workspaceId) return;
    setSaving(true);
    const previous = enabled;
    setEnabled(next);
    try {
      await memoryClient.setWorkspaceEnabled(workspaceId, next);
    } catch {
      setEnabled(previous);
      toast.error(t("memory.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <label className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-3">
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Brain className="h-3.5 w-3.5 text-muted-foreground" />
          {t("memory.workspaceAdminLabel")}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {t("memory.workspaceAdminHint")}
        </span>
      </span>
      <Switch
        checked={enabled}
        data-testid="memory-admin-switch"
        disabled={saving}
        onCheckedChange={(checked) => void handleToggle(checked)}
      />
    </label>
  );
}

/**
 * Resolves the workspace whose memories to show. Memories are read from a
 * workspace on the server (the workspace scope is per workspace), so with no
 * workspace the panel shows its empty state rather than guessing one.
 */
export function MemoryPanel() {
  const { data: orgs } = authClient.useListOrganizations();
  const { data: activeOrg } = authClient.useActiveOrganization();
  const teamId = resolveBillingTeamId({
    activeOrg: activeOrg as BillingOrg | null | undefined,
    orgs: (orgs ?? []) as BillingOrg[],
  });
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    if (!teamId) {
      setWorkspaceId(null);
      return;
    }
    ensureDashboardWorkspace(teamId)
      .then((result) => {
        if (!cancelled) setWorkspaceId(result.active?.id ?? null);
      })
      .catch(() => {
        if (!cancelled) setWorkspaceId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [teamId]);

  return <MemoryPanelContent workspaceId={workspaceId} />;
}
