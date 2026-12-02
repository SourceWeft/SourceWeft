"use client";

import { useState } from "react";
import { AlertTriangle, Brain, Loader2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  MEMORY_FORGET_TOOL_NAME,
  MEMORY_SAVE_TOOL_NAME,
} from "@sourceweft/contracts/agent-tools";
import {
  MEMORY_TOOL_RESULT_TYPE,
  type MemoryScope,
  type MemoryToolAction,
} from "@sourceweft/contracts/memory";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { memoryClient } from "../../../../../lib/sdk";
import { toObjectRecord } from "../../../../../lib/records";
import {
  ASSISTANT_ACTIVITY_DETAIL_CLASS,
  ASSISTANT_ACTIVITY_ICON_CLASS,
  ASSISTANT_ACTIVITY_LABEL_CLASS,
  ASSISTANT_ACTIVITY_ROW_CLASS,
} from "./assistant-activity-layout";
import type { ToolCallRecord } from "./types";

/** The two chat memory tools own this card instead of the generic tool card. */
export function isMemoryToolCard(toolName: string) {
  return (
    toolName === MEMORY_SAVE_TOOL_NAME || toolName === MEMORY_FORGET_TOOL_NAME
  );
}

/**
 * Exactly how the card undoes a successful change. It comes from the tool
 * result, never guessed from the action: a scope-only move moves the scope
 * back, a content change reverts (keyed to the version it wrote), and a change
 * to both does both. `versionId` is optional only to tolerate legacy results
 * that predate it. Null means there is nothing to undo.
 */
export type MemoryCardUndo =
  | { kind: "remove" }
  | { kind: "restore" }
  | { kind: "revert"; versionId?: string }
  | { kind: "move"; toScope: MemoryScope }
  | { kind: "revertMove"; versionId?: string; toScope: MemoryScope };

function isScope(value: unknown): value is MemoryScope {
  return value === "user" || value === "workspace";
}

/** Read the undo descriptor the tool result carries, or null if it has none. */
function parseUndo(value: unknown): MemoryCardUndo | null {
  const record = toObjectRecord(value);
  if (!record) {
    return null;
  }
  const versionId =
    typeof record.versionId === "string" ? record.versionId : undefined;
  switch (record.kind) {
    case "remove":
      return { kind: "remove" };
    case "restore":
      return { kind: "restore" };
    case "revert":
      return { kind: "revert", versionId };
    case "move":
      return isScope(record.toScope)
        ? { kind: "move", toScope: record.toScope }
        : null;
    case "revertMove":
      return isScope(record.toScope)
        ? { kind: "revertMove", versionId, toScope: record.toScope }
        : null;
    default:
      return null;
  }
}

/**
 * The undo for an older stored result that predates the `undo` descriptor,
 * derived from its action alone. A legacy "updated" reverts without a version
 * id, as it did before.
 */
function legacyUndo(action: MemoryToolAction): MemoryCardUndo | null {
  switch (action) {
    case "added":
      return { kind: "remove" };
    case "updated":
      return { kind: "revert" };
    case "forgotten":
      return { kind: "restore" };
    default:
      return null;
  }
}

/** What the card renders, read from the tool's result (object or JSON string). */
export type MemoryCardDisplay =
  | {
      ok: true;
      redacted: false;
      action: MemoryToolAction;
      id: string;
      scope: MemoryScope;
      content: string;
      undo: MemoryCardUndo | null;
    }
  // Another member reading a shared thread: the memory tool ran, but the
  // server stripped the content, id and scope, so there is nothing to undo.
  | { ok: true; redacted: true }
  | { ok: false }
  | null;

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    return toObjectRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

/**
 * The result itself may arrive wrapped: the server stores and streams a
 * serialized LangChain ToolMessage (`kwargs.content`), which the thread
 * normalizer reduces to `{ content }`. Either way `content` holds the JSON.
 */
function parseOutput(output: unknown): Record<string, unknown> | null {
  if (typeof output === "string") {
    return parseJsonRecord(output);
  }
  const record = toObjectRecord(output);
  if (!record || record.type === MEMORY_TOOL_RESULT_TYPE) {
    return record;
  }
  const content = toObjectRecord(record.kwargs)?.content ?? record.content;
  return typeof content === "string" ? parseJsonRecord(content) : record;
}

export function readMemoryCardDisplay(
  toolCall: ToolCallRecord,
): MemoryCardDisplay {
  const record = parseOutput(toolCall.output);
  if (!record || record.type !== MEMORY_TOOL_RESULT_TYPE) {
    return toolCall.status === "error" ? { ok: false } : null;
  }
  if (record.redacted === true) {
    return { ok: true, redacted: true };
  }
  if (record.ok !== true) {
    return { ok: false };
  }
  const memory = toObjectRecord(record.memory);
  const id = memory?.id;
  const scope = memory?.scope;
  const content = memory?.content;
  if (
    typeof id !== "string" ||
    (scope !== "user" && scope !== "workspace") ||
    typeof content !== "string"
  ) {
    return { ok: false };
  }
  const action = record.action as MemoryToolAction;
  return {
    ok: true,
    redacted: false,
    action,
    id,
    scope,
    content,
    undo: parseUndo(record.undo) ?? legacyUndo(action),
  };
}

/** Run the one or two SDK calls that undo a change. */
async function performUndo(
  memory: typeof memoryClient,
  undo: MemoryCardUndo,
  workspaceId: string,
  id: string,
): Promise<void> {
  switch (undo.kind) {
    case "remove":
      await memory.remove(workspaceId, id);
      return;
    case "restore":
      await memory.restore(workspaceId, id);
      return;
    case "revert":
      await memory.revert(workspaceId, id, undo.versionId);
      return;
    case "move":
      await memory.update(workspaceId, id, { scope: undo.toScope });
      return;
    case "revertMove":
      // Revert the content first, keyed to the version this edit wrote: if a
      // later edit has moved the memory on, this throws and the scope is left
      // alone, so the undo fails cleanly instead of half-applying.
      await memory.revert(workspaceId, id, undo.versionId);
      await memory.update(workspaceId, id, { scope: undo.toScope });
      return;
  }
}

export function MemoryToolCard({
  toolCall,
  workspaceId,
}: {
  toolCall: ToolCallRecord;
  workspaceId?: string | null;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const display = readMemoryCardDisplay(toolCall);
  const [undoState, setUndoState] = useState<"idle" | "undoing" | "undone">(
    "idle",
  );

  if (!display) {
    return null;
  }

  const saved = display.ok && !display.redacted ? display : null;
  const failed = !display.ok;
  const title = failed
    ? t("memory.notSaved")
    : saved
      ? t(`memory.action.${saved.action}`)
      : t("memory.changed");

  const runUndo = async () => {
    if (!saved || !saved.undo || !workspaceId || undoState !== "idle") {
      return;
    }
    setUndoState("undoing");
    try {
      await performUndo(memoryClient, saved.undo, workspaceId, saved.id);
      setUndoState("undone");
      toast.success(t("memory.undone"));
    } catch {
      setUndoState("idle");
      toast.error(t("memory.undoFailed"));
    }
  };

  const canUndo = Boolean(saved?.undo) && Boolean(workspaceId);

  return (
    <div className="group text-muted-foreground">
      <div className={ASSISTANT_ACTIVITY_ROW_CLASS}>
        <span className={ASSISTANT_ACTIVITY_ICON_CLASS}>
          {failed ? (
            <AlertTriangle className="size-3.5 text-destructive" />
          ) : (
            <Brain className="size-3.5 text-muted-foreground/75" />
          )}
        </span>
        <span className={ASSISTANT_ACTIVITY_LABEL_CLASS}>
          <span
            className="shrink-0 text-[13px] text-foreground/80"
            title={title}
          >
            {title}
          </span>
          {saved ? (
            <span
              className="min-w-0 truncate text-[13px] text-muted-foreground/70"
              title={saved.content}
            >
              {saved.content}
            </span>
          ) : null}
        </span>
        {canUndo ? (
          <button
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground/70 text-xs transition-colors hover:text-foreground disabled:opacity-60"
            disabled={undoState !== "idle"}
            onClick={() => void runUndo()}
            type="button"
          >
            {undoState === "undoing" ? (
              <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
            ) : (
              <Undo2 className="size-3" />
            )}
            {undoState === "undone" ? t("memory.undone") : t("memory.undo")}
          </button>
        ) : null}
      </div>
      {saved ? (
        <div className={cn(ASSISTANT_ACTIVITY_DETAIL_CLASS)}>
          <p className="whitespace-pre-wrap break-words">{saved.content}</p>
          <p className="text-muted-foreground/60 text-xs">
            {t(`memory.scope.${saved.scope}`)}
          </p>
        </div>
      ) : null}
    </div>
  );
}
