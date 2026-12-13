"use client";

import { formatDisplayDate } from "@/lib/i18n/format";
import { useLocale as useDisplayLocale } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  MoreHorizontal,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  artifactVersionMediaProjectionSchema,
  type ShareLink,
} from "@sourceweft/contracts";
import { htmlArtifactRecordCapabilities } from "@sourceweft/contracts/html-artifact";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@sourceweft/ui-web/components/ui/alert-dialog";
import {
  Button,
  buttonVariants,
} from "@sourceweft/ui-web/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { contentClient } from "../../../../../lib/sdk";
import {
  forgetArtifactShare,
  loadArtifactShare,
} from "./artifact-share-lookup";
import { ArtifactPageData } from "./artifact-page-data";
import { ShareArtifactDialog } from "./share-artifact-dialog";
import {
  artifactTitle,
  artifactTypeLabel,
  resolveArtifactDownloadUrl,
  resolveArtifactPageUrl,
  resolveArtifactProxyFileUrl,
} from "../sources-hub/artifacts";
import { emitArtifactDeleted } from "../sources-hub/artifacts/artifact-delete-events";
import { getErrorMessage } from "../sources-hub/lib/errors";
import { TypeBadge } from "../sources-hub/type-badge";
import type { ArtifactListItem } from "../sources-hub/types";
import {
  FailedArtifactPreview,
  PendingArtifactPreview,
  UnsupportedArtifactPreview,
} from "./fallbacks";
import { resolveArtifactPreviewRenderer } from "./preview-registry";
import { ReportEvidencePanel } from "./report-evidence-panel";
import type { ArtifactPreviewLayout } from "./types";
import { isArtifactPending, payloadRecord } from "./utils";
import { useLiveArtifact } from "./artifact-live-refresh";
import { withArtifactVersionMediaProxyUrls } from "../chat-canvas/use-artifact-version-media";
import { swipeBackProps } from "@/lib/left-edge-swipe";

export function ArtifactPreviewPanel({
  artifact: openedArtifact,
  className,
  layout = "panel",
  onClose,
  onDeleted,
  workspaceId,
}: {
  artifact: ArtifactListItem;
  className?: string;
  layout?: ArtifactPreviewLayout;
  onClose?: () => void;
  /** After a successful delete; defaults to `onClose` when omitted. */
  onDeleted?: () => void;
  workspaceId?: string | null;
}) {
  // A background generation (a table) refreshes itself while it runs.
  const artifact = useLiveArtifact(openedArtifact, workspaceId);
  const displayLocale = useDisplayLocale();
  const t = useTranslations("dashboardChatFiles");
  const tHub = useTranslations("dashboardSourcesHub");
  const pageUrl = resolveArtifactPageUrl({ artifact, workspaceId });
  const proxyFileUrl = resolveArtifactProxyFileUrl({ artifact, workspaceId });
  const downloadUrl = resolveArtifactDownloadUrl({ artifact, workspaceId });
  const title = artifactTitle(artifact);
  const storedPayload = payloadRecord(artifact);
  // State, not a ref: the preview portals into it, so it must re-render once
  // the slot exists.
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const versionMedia =
    artifactVersionMediaProjectionSchema.safeParse(storedPayload);
  const payload =
    versionMedia.success && workspaceId
      ? withArtifactVersionMediaProxyUrls(versionMedia.data, workspaceId)
      : storedPayload;
  const previewContext = {
    artifact,
    downloadUrl,
    layout,
    pageUrl,
    payload,
    proxyFileUrl,
    title,
    toolbar,
    workspaceId,
  };
  const renderer = resolveArtifactPreviewRenderer(previewContext);
  const canOpenFile = artifact.capabilities?.canOpenFile ?? Boolean(pageUrl);
  const canDownloadFile =
    artifact.capabilities?.canDownloadFile ?? Boolean(downloadUrl);
  const canUseDefaultOpen = !renderer?.blocksDefaultOpen;
  const canUseDefaultDownload = !renderer?.blocksDefaultDownload;
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // Sharing publishes a finished artifact publicly; only offer it once the
  // artifact is ready and we know which workspace it lives in.
  const canShare = artifact.status === "ready" && Boolean(workspaceId);
  const canDelete = Boolean(workspaceId);

  // The share state is owned here, not by the dialog: the header badge needs
  // it before the dialog ever opens, and the dialog's mutations flow back
  // through setShare so badge and dialog can never disagree.
  const [share, setShare] = useState<ShareLink | null>(null);
  const [isShareLoading, setIsShareLoading] = useState(false);

  useEffect(() => {
    setShare(null);
    if (!canShare || !workspaceId) {
      return;
    }
    let cancelled = false;
    setIsShareLoading(true);
    // One outstanding lookup is shared by every mounted panel (Hub inline
    // plus expanded dialog, doubled by StrictMode); see artifact-share-lookup.
    loadArtifactShare(workspaceId, artifact.id)
      .then((result) => {
        if (!cancelled) setShare(result);
      })
      .catch(() => {
        // Not being allowed to read share state (e.g. not the creator) simply
        // means no badge; the dialog surfaces its own errors on mutation.
      })
      .finally(() => {
        if (!cancelled) setIsShareLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [artifact.id, canShare, workspaceId]);

  useEffect(() => {
    if (!onClose) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      // A frameless preview takes this Escape to come back to the panel.
      if (document.querySelector("[data-artifact-immersive]")) {
        return;
      }
      // A menu or dialog opened over the panel closes itself. One that holds
      // the panel (a mobile sheet) and the details drawer do not count.
      const layer =
        event.target instanceof Element
          ? event.target.closest(
              '[role="menu"], [role="dialog"], [role="alertdialog"]',
            )
          : null;
      if (
        layer &&
        !layer.contains(panelRef.current) &&
        !layer.hasAttribute("data-artifact-details")
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      // The details drawer is on top of the panel, so it goes first.
      if (detailsOpen) {
        setDetailsOpen(false);
        return;
      }
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [detailsOpen, onClose]);

  const handleOpenExternal = () => {
    if (!canUseDefaultOpen) {
      toast.error(t("toasts.openHandledByPreview"));
      return;
    }
    if (!canOpenFile || !pageUrl) {
      toast.error(t("toasts.noPreviewFile"));
      return;
    }
    window.open(pageUrl, "_blank", "noopener,noreferrer");
  };

  const handleDownload = () => {
    if (!canUseDefaultDownload) {
      toast.error(t("toasts.downloadHandledByPreview"));
      return;
    }
    if (!canDownloadFile || !downloadUrl) {
      toast.error(t("toasts.noDownloadableFile"));
      return;
    }

    const link = document.createElement("a");
    link.href = downloadUrl;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleDelete = async () => {
    if (!workspaceId || isDeleting) {
      return;
    }
    setIsDeleting(true);
    try {
      await contentClient.deleteArtifact(workspaceId, artifact.id);
      emitArtifactDeleted({ workspaceId, artifactId: artifact.id });
      toast.success(t("toasts.deleted"));
      setDeleteOpen(false);
      (onDeleted ?? onClose)?.();
    } catch (error) {
      toast.error(getErrorMessage(error, t("toasts.deleteFailed")));
    } finally {
      setIsDeleting(false);
    }
  };

  const isPageLayout = layout === "page";
  const previewContent = renderer ? (
    renderer.render(previewContext)
  ) : isArtifactPending(artifact) ? (
    <PendingArtifactPreview />
  ) : artifact.status === "failed" ? (
    <FailedArtifactPreview message={artifact.errorMessage} />
  ) : (
    <UnsupportedArtifactPreview />
  );

  const bleed = Boolean(renderer?.bleed);
  const metadata = (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
      <TypeBadge
        label={artifactTypeLabel(artifact.artifactType, (key) => tHub(key))}
      />
      <TypeBadge label={artifact.status} />
      <span>
        {formatDisplayDate(new Date(artifact.createdAt), displayLocale)}
      </span>
      {artifact.completedAt ? (
        <span>
          {t("labels.completedAt", {
            date: formatDisplayDate(
              new Date(artifact.completedAt),
              displayLocale,
            ),
          })}
        </span>
      ) : null}
    </div>
  );
  const extras = (
    <>
      {/* Decides for itself whether this artifact is a ready HTML report with
          a member-readable source file; the shell stays feature-agnostic. */}
      <ReportEvidencePanel artifact={artifact} workspaceId={workspaceId} />

      {/* Likewise decides for itself: only HTML pages that declare storage. */}
      <ArtifactPageData
        artifact={artifact}
        title={title}
        workspaceId={workspaceId}
      />

      {artifact.promptText ? (
        <div className="mt-3 rounded-xl border bg-background/70 p-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
            {t("labels.prompt")}
          </p>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            {artifact.promptText}
          </p>
        </div>
      ) : null}
    </>
  );
  const publicBadge = share ? (
    <button
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
      onClick={() => setShareOpen(true)}
      title={t("labels.sharedManageTitle")}
      type="button"
    >
      <Globe className="size-3" />
      {t("labels.public")}
    </button>
  ) : null;
  const closeLabel = isPageLayout
    ? t("actions.close")
    : t("actions.artifactsBack");
  const compactHeader = (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b bg-muted/20 px-2">
      {onClose ? (
        <Button
          {...(isPageLayout ? {} : swipeBackProps)}
          aria-label={closeLabel}
          onClick={onClose}
          size="icon-sm"
          title={closeLabel}
          type="button"
          variant="ghost"
        >
          {isPageLayout ? (
            <X className="size-3.5" />
          ) : (
            <ArrowLeft className="size-3.5" />
          )}
        </Button>
      ) : null}
      <h3 className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-foreground">
        {title}
      </h3>
      {publicBadge}
      <div className="flex shrink-0 items-center gap-0.5" ref={setToolbar} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t("actions.more")}
            size="icon-sm"
            title={t("actions.more")}
            type="button"
            variant="ghost"
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max max-w-72">
          {canShare ? (
            <DropdownMenuItem onSelect={() => setShareOpen(true)}>
              <Share2 className="size-3.5" />
              {t("actions.share")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={!pageUrl || !canOpenFile || !canUseDefaultOpen}
            onSelect={handleOpenExternal}
          >
            <ExternalLink className="size-3.5" />
            {t("actions.openInNewTab")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDetailsOpen(true)}>
            <Info className="size-3.5" />
            {t("actions.details")}
          </DropdownMenuItem>
          {canDelete ? (
            <DropdownMenuItem
              onSelect={() => setDeleteOpen(true)}
              variant="destructive"
            >
              <Trash2 className="size-3.5" />
              {t("actions.delete")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <section
      ref={panelRef}
      className={cn(
        "relative flex h-full min-h-0 flex-col bg-background text-foreground",
        isPageLayout ? "overflow-hidden" : "border-l",
        className,
        // A page that fills its host does not keep the reading column.
        bleed && isPageLayout && "max-w-none border-x-0",
      )}
    >
      {bleed ? (
        compactHeader
      ) : (
        <div
          className={cn(
            "shrink-0 border-b bg-muted/20",
            isPageLayout ? "px-4 py-3 sm:px-5" : "px-3 py-3",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            {onClose ? (
              <Button
                {...(isPageLayout ? {} : swipeBackProps)}
                className="gap-1.5"
                onClick={onClose}
                size="xs"
                type="button"
                variant="ghost"
              >
                {isPageLayout ? (
                  <X className="size-3.5" />
                ) : (
                  <ArrowLeft className="size-3.5" />
                )}
                {isPageLayout ? t("actions.close") : t("actions.artifactsBack")}
              </Button>
            ) : (
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  {t("labels.artifactPreview")}
                </p>
              </div>
            )}
            <div className="flex shrink-0 items-center gap-1">
              {canShare ? (
                <Button
                  onClick={() => setShareOpen(true)}
                  size="icon-xs"
                  title={t("actions.share")}
                  type="button"
                  variant="ghost"
                >
                  <Share2 className="size-3.5" />
                  <span className="sr-only">{t("actions.share")}</span>
                </Button>
              ) : null}
              <Button
                disabled={!pageUrl || !canOpenFile || !canUseDefaultOpen}
                onClick={handleOpenExternal}
                size="icon-xs"
                title={t("actions.openInNewTab")}
                type="button"
                variant="ghost"
              >
                <ExternalLink className="size-3.5" />
                <span className="sr-only">{t("actions.openInNewTab")}</span>
              </Button>
              <Button
                disabled={
                  !downloadUrl || !canDownloadFile || !canUseDefaultDownload
                }
                onClick={handleDownload}
                size="icon-xs"
                title={t("actions.download")}
                type="button"
                variant="ghost"
              >
                <Download className="size-3.5" />
                <span className="sr-only">{t("actions.download")}</span>
              </Button>
              {canDelete ? (
                <Button
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteOpen(true)}
                  size="icon-xs"
                  title={t("actions.delete")}
                  type="button"
                  variant="ghost"
                >
                  <Trash2 className="size-3.5" />
                  <span className="sr-only">{t("actions.delete")}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="mt-2 min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="min-w-0 truncate text-sm font-medium text-foreground">
                {title}
              </h3>
              {publicBadge}
            </div>
            <div className="mt-1">{metadata}</div>
            {artifact.status === "failed" &&
            (artifact.errorMessage || artifact.errorCode) ? (
              <div className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2">
                {artifact.errorCode ? (
                  <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-destructive">
                    {artifact.errorCode}
                  </p>
                ) : null}
                <p className="mt-0.5 break-words text-xs leading-5 text-destructive/80">
                  {artifact.errorMessage || t("errors.noDetails")}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <div
        className={cn(
          "min-h-0 flex-1",
          bleed
            ? "overflow-hidden"
            : cn(
                "overflow-y-auto bg-muted/10",
                isPageLayout ? "px-4 py-4 sm:px-5" : "px-3 py-3",
              ),
        )}
      >
        {previewContent}

        {bleed ? null : extras}
      </div>

      {/* Inside the panel, under its header: a window-wide sheet would cover
          the chat next to it. Not a portal, so the page's frame stays put. */}
      {bleed && detailsOpen ? (
        <div className="absolute inset-x-0 top-11 bottom-0 z-20 flex justify-end">
          <div
            aria-hidden
            className="min-w-0 flex-1 bg-black/60"
            data-artifact-details-backdrop
            onClick={() => setDetailsOpen(false)}
          />
          <div
            aria-label={title}
            data-artifact-details
            className="flex w-[min(24rem,100%)] shrink-0 flex-col border-l bg-background shadow-lg"
            role="dialog"
          >
            <div className="flex shrink-0 items-start gap-2 p-4">
              <h4 className="min-w-0 flex-1 break-words text-sm font-semibold">
                {title}
              </h4>
              <Button
                aria-label={t("actions.close")}
                autoFocus
                onClick={() => setDetailsOpen(false)}
                size="icon-sm"
                title={t("actions.close")}
                type="button"
                variant="ghost"
              >
                <X className="size-3.5" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
              {metadata}
              {extras}
            </div>
          </div>
        </div>
      ) : null}

      {canShare && workspaceId ? (
        <ShareArtifactDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          workspaceId={workspaceId}
          artifactId={artifact.id}
          title={title}
          share={share}
          isShareLoading={isShareLoading}
          showPublicRecords={
            htmlArtifactRecordCapabilities(artifact.payloadJson).shared
          }
          onShareChange={(next) => {
            // A mutation makes any briefly remembered lookup stale for other
            // mounted panels; forget it before the local state moves on.
            forgetArtifactShare(workspaceId, artifact.id);
            setShare(next);
          }}
        />
      ) : null}

      <AlertDialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("deleteDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs font-medium text-foreground">
            <span className="line-clamp-2 break-words">{title}</span>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>
              {t("actions.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={isDeleting}
              onClick={(event) => {
                event.preventDefault();
                void handleDelete();
              }}
            >
              {isDeleting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("actions.deleting")}
                </>
              ) : (
                t("actions.deleteConfirm")
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
