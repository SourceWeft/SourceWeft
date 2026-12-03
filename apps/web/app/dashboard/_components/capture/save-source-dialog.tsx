"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import { useDashboardChatState } from "../dashboard-chat-state";
import { saveCapturedSource, type SaveTarget } from "./save-source";

const SAVE_EVENT = "sourceweft:save-source";

/**
 * Asks for a page or link to be saved. False when nothing can ask the person,
 * which is the only way anything is ever written.
 */
export function requestSaveSource(target: SaveTarget): boolean {
  const event = new CustomEvent<SaveTarget>(SAVE_EVENT, {
    cancelable: true,
    detail: target,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const ERROR_KEYS: Record<string, string> = {
  PAGES_LIMIT_EXCEEDED: "capture.errorQuota",
  WORKSPACE_ROLE_REQUIRED: "capture.errorReadOnly",
  UNSAVABLE_LINK: "capture.errorLink",
};

function SaveSourceDialog({
  onClose,
  target,
}: {
  onClose: () => void;
  target: SaveTarget;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const { workspaceId, workspaces } = useDashboardChatState();
  const [title, setTitle] = useState(target.title);
  const [chosen, setChosen] = useState(workspaceId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A created but unindexed source, by the workspace it was created in.
  const [created, setCreated] = useState<{
    workspaceId: string;
    sourceId: string;
  } | null>(null);

  const save = async () => {
    if (saving || !chosen) return;
    setSaving(true);
    setError(null);
    const result = await saveCapturedSource(
      chosen,
      { ...target, title },
      created?.workspaceId === chosen
        ? { sourceId: created.sourceId }
        : undefined,
    );
    setSaving(false);
    if (result.ok) {
      toast.success(t("capture.saved"));
      onClose();
      return;
    }
    if (result.sourceId) {
      setCreated({ workspaceId: chosen, sourceId: result.sourceId });
    }
    setError(t(ERROR_KEYS[result.code] ?? "capture.errorGeneric"));
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("capture.saveTitle")}</DialogTitle>
          <DialogDescription className="break-all">
            {target.url}
          </DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1 text-sm">
          {t("capture.title")}
          <Input
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
            value={title}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("capture.workspace")}
          <select
            className="h-9 rounded-md border bg-background px-2"
            disabled={saving}
            onChange={(event) => setChosen(event.target.value)}
            value={chosen}
          >
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
        </label>
        {target.kind === "text" ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/55 p-2 font-sans text-xs">
            {target.text}
          </pre>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            disabled={saving}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {t("capture.cancel")}
          </Button>
          <Button
            disabled={saving || !chosen}
            onClick={() => void save()}
            type="button"
          >
            {saving ? t("capture.saving") : t("capture.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Mounted once in the dashboard: shows the confirmation for each request. */
export function SaveSourceHost() {
  const [request, setRequest] = useState<{
    id: number;
    target: SaveTarget;
  } | null>(null);

  useEffect(() => {
    let id = 0;
    const onSave = (event: Event) => {
      event.preventDefault();
      id += 1;
      setRequest({ id, target: (event as CustomEvent<SaveTarget>).detail });
    };
    window.addEventListener(SAVE_EVENT, onSave);
    return () => window.removeEventListener(SAVE_EVENT, onSave);
  }, []);

  return request ? (
    <SaveSourceDialog
      key={request.id}
      onClose={() => setRequest(null)}
      target={request.target}
    />
  ) : null;
}
