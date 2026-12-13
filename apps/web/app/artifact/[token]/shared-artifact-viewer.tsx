"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, Maximize2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  resolveArtifactPreview,
  type ArtifactPreviewContext,
} from "@sourceweft/agent-tool-registry/ui";
import type { PublicSharedArtifactResponse } from "@sourceweft/contracts";
import { RawImage } from "../../_components/raw-image";
import {
  ArtifactFileDownloads,
  artifactDownloadFiles,
  artifactPrimaryPreviewFile,
} from "@sourceweft/builtin-tool-publish-artifact/ui";
import { Preview } from "@sourceweft/preview/react";
import { createPublicArtifactRecordsTransport } from "../../../lib/artifact-records-transport";
import { contentClient } from "../../../lib/sdk";
import { useArtifactStorageText } from "../../../lib/use-artifact-storage-text";
import { ShareCapabilityHosts } from "./share-capability-hosts";

type SharedArtifact = PublicSharedArtifactResponse["artifact"];

/**
 * Public share viewer chrome (header + content + footer) with an immersive
 * fullscreen mode that hides the header/footer and shows only the artifact.
 *
 * Fullscreen uses the native Fullscreen API on the stage element — real
 * whole-browser fullscreen — and falls back to a CSS overlay only when the
 * browser can't do element fullscreen (e.g. iOS Safari). The stage stays mounted
 * across the toggle, so entering fullscreen never re-fetches or re-parses.
 *
 * Per-type UI comes from the capability registry (`resolveArtifactPreview`) —
 * the same pluggable path the in-app panel uses — so a type's custom viewer
 * (e.g. the pptx deck, the image viewer) lives in its package, not here. This
 * shell stays generic: chrome, fullscreen, and a MIME-based fallback for types
 * with no capability UI. A new type is supported by adding its package UI, with
 * no change to this file.
 */
export function SharedArtifactViewer({
  artifact,
}: {
  artifact: SharedArtifact;
}) {
  const t = useTranslations("artifactShare");
  const storageText = useArtifactStorageText();
  const stageRef = useRef<HTMLDivElement>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [overlayFullscreen, setOverlayFullscreen] = useState(false);
  // The header slot a whole-page preview puts its controls in.
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const immersive = nativeFullscreen || overlayFullscreen;
  const title = artifact.title || t("fallbackTitle");

  // Resolve the artifact's own preview UI from the capability registry — the
  // same pluggable path the in-app panel uses, so each type's custom UI lives in
  // its package rather than being hardcoded here. The context is PUBLIC: its
  // inputs are the token-gated `/raw` bytes (`proxyFileUrl`), the preview image,
  // and — for types that client-render — a capability-sanitized `payload` whose
  // asset URLs already point at the token-scoped public asset route. A type with
  // neither a file nor a payload has nothing to render here and degrades to the
  // poster/download fallback below. `layout: "page"` renders full-bleed.
  const capability = useMemo(() => {
    if (!artifact.fileUrl && !artifact.payload) {
      return null;
    }
    const context: ArtifactPreviewContext = {
      artifact: {
        id: artifact.token,
        workspaceId: "",
        artifactType: artifact.artifactType,
        status: "ready",
        errorMessage: null,
      },
      downloadUrl: artifact.downloadUrl,
      layout: "page",
      pageUrl: null,
      payload: (artifact.payload as Record<string, unknown> | null) ?? {},
      proxyFileUrl: artifact.fileUrl,
      previewImageUrl: artifact.previewImageUrl,
      surface: "share",
      title,
      workspaceId: null,
      // Token-bound and read-only: no session is used, and only collections
      // the owner marked public answer.
      records: createPublicArtifactRecordsTransport(
        contentClient,
        artifact.token,
      ),
      storageText,
      toolbar,
    };
    try {
      return resolveArtifactPreview(context) ?? null;
    } catch {
      return null;
    }
  }, [artifact, title, storageText, toolbar]);
  const capabilityContent = capability?.content ?? null;
  // A whole page takes the window under one header row, with no footer.
  const bleed = Boolean(capability?.bleed);
  // A capability that renders its own download (e.g. the video presentation's
  // client-render overlay) suppresses the header's generic file download, so a
  // viewer never sees two.
  const capabilityOwnsDownload =
    Boolean(capability?.blocksDefaultDownload) ||
    (!capabilityContent &&
      artifactDownloadFiles(
        (artifact.payload as Record<string, unknown> | null)?.versionFiles,
      ).length > 0);

  const hasVisual =
    Boolean(capabilityContent) ||
    Boolean(artifact.fileUrl) ||
    Boolean(artifact.previewImageUrl);

  // Track the browser's own fullscreen state so Esc / F11 / the OS control keep
  // our UI in sync.
  useEffect(() => {
    const onChange = () =>
      setNativeFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Fallback path only (no native fullscreen): Esc exits, body scroll locked.
  useEffect(() => {
    if (!overlayFullscreen) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOverlayFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [overlayFullscreen]);

  const enterFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (stage?.requestFullscreen) {
      stage.requestFullscreen().catch(() => setOverlayFullscreen(true));
    } else {
      setOverlayFullscreen(true);
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    }
    setOverlayFullscreen(false);
  }, []);

  // Capability UI wins; otherwise a generic, type-agnostic fallback keyed off
  // the served bytes: embeddable files (image/pdf/text/media) in a sandboxed
  // iframe, else the poster image, else a download prompt.
  const primary = artifactPrimaryPreviewFile(
    (artifact.payload as Record<string, unknown> | null)?.versionFiles,
  );
  const preview =
    capabilityContent ??
    (artifact.fileUrl ? (
      <Preview
        source={{
          name: primary?.fileName ?? title,
          mimeType: primary?.contentType,
          url: artifact.fileUrl,
        }}
      />
    ) : artifact.previewImageUrl ? (
      <div className="flex h-full flex-col items-center justify-center overflow-auto p-6">
        <RawImage
          alt={title}
          src={artifact.previewImageUrl}
          className="max-h-full max-w-full rounded-lg border object-contain shadow-sm"
        />
      </div>
    ) : artifact.fileUrl ? (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {t("noBrowserPreview")}
      </div>
    ) : (
      <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
        {t("nothingToPreview")}
      </div>
    ));

  const madeWith = (
    <Link
      className="text-xs text-muted-foreground hover:text-foreground"
      href="/"
      rel="noopener"
    >
      {t.rich("madeWith", {
        brand: (chunks) => <span className="font-medium">{chunks}</span>,
      })}
    </Link>
  );

  return (
    <main
      className={`flex flex-col bg-background ${bleed ? "h-dvh" : "min-h-dvh"}`}
    >
      <header
        className={`items-center justify-between gap-3 border-b px-4 py-2.5 ${
          immersive ? "hidden" : "flex"
        }`}
      >
        {/* Stacked on a phone, so the notice never squeezes out the title. */}
        <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
          <span className="min-w-0 truncate text-sm font-medium sm:flex-1">
            {title}
          </span>
          {bleed ? (
            // Anyone can publish a page here, so a visitor is always told
            // whose content it is before they type anything into it.
            <span className="min-w-0 truncate text-[11px] leading-tight text-muted-foreground sm:text-xs">
              {t("userGenerated")}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          {bleed ? (
            <div className="flex items-center gap-0.5" ref={setToolbar} />
          ) : null}
          {hasVisual && !capability?.blocksDefaultFullscreen ? (
            <button
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={enterFullscreen}
              title={t("fullscreen")}
              type="button"
            >
              <Maximize2 className="size-3.5" />
              {t("fullscreen")}
            </button>
          ) : null}
          {artifact.downloadUrl && !capabilityOwnsDownload ? (
            <a
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              href={artifact.downloadUrl}
              rel="noopener"
              title={t("download")}
            >
              <Download className="size-3.5" />
              {t("download")}
            </a>
          ) : null}
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {t("viewCount", { count: artifact.viewCount })}
          </span>
          {bleed ? (
            <>
              <span className="hidden sm:inline">{madeWith}</span>
              {/* A phone has room for the name only. */}
              <Link
                className="text-xs font-medium text-muted-foreground sm:hidden"
                href="/"
                rel="noopener"
              >
                SourceWeft
              </Link>
            </>
          ) : null}
        </div>
      </header>

      <div
        ref={stageRef}
        className={`relative bg-background ${
          overlayFullscreen
            ? "fixed inset-0 z-50"
            : nativeFullscreen
              ? // In the native-fullscreen top layer the stage is no longer a
                // flex child, so `flex-1` gives no height and `h-full` children
                // collapse. Pin an explicit viewport box so any preview fills.
                "h-screen w-screen"
              : "min-h-0 flex-1"
        }`}
      >
        {immersive ? (
          <button
            className="absolute left-3 top-3 z-20 grid size-9 place-items-center rounded-full bg-black/25 text-white/90 backdrop-blur-sm transition hover:bg-black/45"
            onClick={exitFullscreen}
            title={t("exitFullscreenEsc")}
            type="button"
          >
            <X className="size-4" />
            <span className="sr-only">{t("exitFullscreen")}</span>
          </button>
        ) : null}
        {/* Fill via absolute inset, not `h-full`: an abs box takes the stage's
            used size directly, so it works even where percentage-height
            collapses (the native-fullscreen top layer). Same for every preview
            type — iframe or canvas. */}
        <div className="absolute inset-0 flex min-h-0 flex-col">
          {!capabilityContent && (
            <ArtifactFileDownloads
              files={
                (artifact.payload as Record<string, unknown> | null)
                  ?.versionFiles
              }
            />
          )}
          <div className="min-h-0 flex-1">
            <ShareCapabilityHosts>{preview}</ShareCapabilityHosts>
          </div>
        </div>
      </div>

      {bleed ? null : (
        <footer
          className={`border-t px-4 py-2 text-center ${immersive ? "hidden" : ""}`}
        >
          {madeWith}
        </footer>
      )}
    </main>
  );
}
