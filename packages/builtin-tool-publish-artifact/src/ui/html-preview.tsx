"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Code2,
  Copy,
  Database,
  Download,
  Expand,
  Eye,
  ChevronLeft,
  ChevronRight,
  Grid2X2,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@sourceweft/ui-web/components/ui/popover";
import {
  htmlIframeAllow,
  htmlIframeSandbox,
  NO_RUNTIME_GRANT,
  type ArtifactRuntimeGrant,
} from "@sourceweft/contracts/artifact-execution";
import {
  PRESENTATION_PROTOCOL,
  presentationEventSchema,
  type PresentationCapability,
  type PresentationState,
} from "@sourceweft/contracts/html-artifact";
import {
  ArtifactFileDownloads,
  artifactDownloadFiles,
} from "./artifact-file-downloads";
import { ARTIFACT_LIMITS } from "@sourceweft/contracts/artifact-files";
import type { ArtifactRecordsTransport } from "@sourceweft/contracts/artifact-records";
import {
  DEFAULT_ARTIFACT_STORAGE_TEXT,
  formatArtifactText,
  type ArtifactStorageText,
} from "@sourceweft/contracts/artifact-storage-text";
import { ArtifactBridgeHost, artifactRuntimeUrl } from "./artifact-bridge";
import {
  ArtifactStorageBar,
  ExternalLinkPrompt,
  NavigatedAwayNotice,
} from "./artifact-storage-ui";

export type HtmlPreviewFile = {
  fileName: string;
  role: string;
  url: string | null;
  downloadUrl?: string | null;
  access?: "artifact" | "private";
  byteLength?: number;
};

/** One renderer for every producer. No generation engine is imported here. */
export function HtmlPreview({
  fileUrl,
  downloadUrl,
  title,
  presentation,
  files = [],
  storage,
  runtime = NO_RUNTIME_GRANT,
  records = null,
  text,
  toolbar,
}: {
  fileUrl: string;
  downloadUrl: string | null;
  title: string;
  presentation?: PresentationCapability;
  files?: readonly HtmlPreviewFile[];
  /** What this exact version declares; the backend enforces it regardless. */
  storage?: { storage: boolean; shared: boolean };
  /**
   * The runtime relaxations this exact version declared. The same stored
   * metadata drives the response CSP, so the frame attributes can never grant
   * more than the policy the server sends.
   */
  runtime?: ArtifactRuntimeGrant;
  /** Bound to this version by the host; null where storage cannot work. */
  records?: ArtifactRecordsTransport | null;
  /** The storage prompts in the viewer's language; English when omitted. */
  text?: ArtifactStorageText;
  /**
   * The host's header slot. When the host has one the controls go there and no
   * row is drawn above the page; null while the host is still mounting it.
   */
  toolbar?: HTMLElement | null;
}) {
  const hosted = toolbar !== undefined;
  const [isImmersive, setIsImmersive] = useState(false);
  const [handleIdle, setHandleIdle] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [frameGeneration, setFrameGeneration] = useState(0);
  const [navigatedAway, setNavigatedAway] = useState(false);
  const [pendingLink, setPendingLink] = useState<URL | null>(null);
  const bridge = useRef<ArtifactBridgeHost | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [source, setSource] = useState<string | null>(null);
  const sourceCache = useRef<{ url: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [state, setState] = useState<PresentationState | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const channelId = useMemo(() => crypto.randomUUID(), [fileUrl]);
  const sequence = useRef(0);
  const connected = useRef(false);
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const handshakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadSource = useCallback(
    async (signal?: AbortSignal) => {
      if (sourceCache.current?.url === fileUrl) return sourceCache.current.text;
      const response = await fetch(fileUrl, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (!response.ok)
        throw new Error(
          `Could not read HTML (${response.status}). Reload to check access and version.`,
        );
      const declaredSize = Number(response.headers.get("content-length"));
      if (declaredSize > ARTIFACT_LIMITS.htmlBytes)
        throw new Error("HTML exceeds the supported size.");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("The HTML response has no body.");
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > ARTIFACT_LIMITS.htmlBytes) {
            await reader.cancel();
            throw new Error("HTML exceeds the supported size.");
          }
          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (!signal?.aborted) sourceCache.current = { url: fileUrl, text };
      return text;
    },
    [fileUrl],
  );

  useEffect(() => {
    setSource(null);
    setError(null);
    setCopied(false);
    setState(null);
    setConnectionError(null);
    sourceCache.current = null;
    setNavigatedAway(false);
    setPendingLink(null);
  }, [fileUrl]);

  // The bridge reads the transport through a ref: a new transport object for
  // the same document must not rebuild the host, which would close the port
  // the page already holds and forget that the frame has loaded.
  const transportRef = useRef<ArtifactRecordsTransport | null>(null);
  transportRef.current = storage?.storage ? records : null;

  // One bridge per iframe document; remounting the iframe makes a new one.
  useEffect(() => {
    const host = new ArtifactBridgeHost({
      frameWindow: () => frame.current?.contentWindow ?? null,
      transport: () => transportRef.current,
      onOpenLink: setPendingLink,
    });
    bridge.current = host;
    const receive = (event: MessageEvent) => host.handleMessage(event);
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      host.close();
      if (bridge.current === host) bridge.current = null;
    };
  }, [fileUrl, frameGeneration]);

  function frameLoaded() {
    if (bridge.current?.frameLoaded() === "navigated") {
      bridge.current.reportNavigation();
      setNavigatedAway(true);
      setPendingLink(null);
      return;
    }
    connect();
  }

  function reloadFrame() {
    setNavigatedAway(false);
    setState(null);
    setFrameGeneration((value) => value + 1);
  }

  function openLink(url: URL) {
    setPendingLink(null);
    window.open(url.href, "_blank", "noopener,noreferrer");
  }

  // The frameless view restyles the box already holding the frame: moving the
  // iframe would reload the page and lose whatever it was doing. The top layer
  // lets that box cover the window from inside a transformed or clipped panel.
  useEffect(() => {
    const element = stage.current;
    if (!isImmersive || !element) return;
    if (typeof element.showPopover === "function") {
      element.setAttribute("popover", "manual");
      element.showPopover();
    }
    // Capture on the window so this runs before the panel or dialog around the
    // preview reads Escape as "close". Keys typed inside the page stay there.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.fullscreenElement) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setIsImmersive(false);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    setHandleIdle(false);
    const idle = setTimeout(() => setHandleIdle(true), 3000);
    return () => {
      clearTimeout(idle);
      window.removeEventListener("keydown", onKey, { capture: true });
      if (element.hasAttribute("popover")) {
        element.hidePopover();
        element.removeAttribute("popover");
      }
      if (document.fullscreenElement === element)
        void document.exitFullscreen();
    };
  }, [isImmersive]);

  // A phone's back gesture leaves the frameless view, not the screen under it.
  useEffect(() => {
    if (!isImmersive) return;
    // Keeping the current state keeps what the app's router stored in it.
    window.history.pushState(
      { ...window.history.state, artifactImmersive: true },
      "",
    );
    const back = () => setIsImmersive(false);
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      // Left by the handle or Escape: drop the entry added for the gesture.
      if (window.history.state?.artifactImmersive) window.history.back();
    };
  }, [isImmersive]);

  useEffect(() => {
    const changed = () =>
      setIsFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  useEffect(() => {
    if (mode !== "source") return;
    const abort = new AbortController();
    void loadSource(abort.signal)
      .then((text) => {
        if (!abort.signal.aborted) setSource(text);
      })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "Could not read HTML",
          );
      });
    return () => abort.abort();
  }, [mode, loadSource]);

  useEffect(() => {
    if (!presentation) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      try {
        if (JSON.stringify(event.data).length > 16_384) return;
      } catch {
        return;
      }
      const parsed = presentationEventSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.channelId !== channelId) return;
      const data = parsed.data;
      if (data.type !== "ready" && !connected.current) return;
      if (data.type === "ack" || (data.type === "error" && data.requestId)) {
        const id = data.requestId!;
        const timer = pending.current.get(id);
        if (!timer) return;
        clearTimeout(timer);
        pending.current.delete(id);
      }
      if (data.type === "error") {
        setConnectionError(data.message);
        return;
      }
      if (data.state.slideCount !== presentation.pages.length) {
        setConnectionError(
          "Presentation page count does not match the published file.",
        );
        return;
      }
      if (data.type === "ready") {
        connected.current = true;
        if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
        setConnectionError(null);
      }
      setState(data.state);
    };
    window.addEventListener("message", receive);
    return () => {
      connected.current = false;
      for (const timer of pending.current.values()) clearTimeout(timer);
      pending.current.clear();
      window.removeEventListener("message", receive);
      if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
    };
  }, [channelId, presentation]);

  function connect() {
    if (!presentation) return;
    setState(null);
    connected.current = false;
    for (const timer of pending.current.values()) clearTimeout(timer);
    pending.current.clear();
    if (handshakeTimer.current) clearTimeout(handshakeTimer.current);
    handshakeTimer.current = setTimeout(
      () =>
        setConnectionError(
          "Presentation controls did not connect. The document's own controls remain available.",
        ),
      5000,
    );
    frame.current?.contentWindow?.postMessage(
      { protocol: PRESENTATION_PROTOCOL, type: "init", channelId },
      "*",
    );
  }

  function command(
    command: "next" | "prev" | "goto" | "overview",
    extra: Record<string, unknown> = {},
  ) {
    if (!state || connectionError) return;
    const requestId = String(++sequence.current);
    pending.current.set(
      requestId,
      setTimeout(() => {
        pending.current.delete(requestId);
        setConnectionError(
          "The presentation did not acknowledge the command. Use its own controls or reload.",
        );
      }, 5000),
    );
    frame.current?.contentWindow?.postMessage(
      {
        protocol: PRESENTATION_PROTOCOL,
        type: "command",
        channelId,
        requestId,
        command,
        ...extra,
      },
      "*",
    );
  }

  async function copySource() {
    try {
      await navigator.clipboard.writeText(await loadSource());
      setCopied(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not copy HTML");
    }
  }

  async function fullscreen() {
    try {
      if (document.fullscreenElement === stage.current) {
        await document.exitFullscreen();
        return;
      }
      if (!stage.current?.requestFullscreen)
        throw new Error("Fullscreen is not available in this browser.");
      await stage.current.requestFullscreen();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not enter fullscreen",
      );
    }
  }

  const copy = text ?? DEFAULT_ARTIFACT_STORAGE_TEXT;
  const downloads = artifactDownloadFiles(files);
  const fileLinks = downloads.length
    ? downloads.map((file) => ({
        label: file.fileName,
        href: file.downloadUrl,
      }))
    : downloadUrl
      ? [{ label: "HTML", href: downloadUrl }]
      : [];
  const framelessButton = (
    <Button
      size="icon-sm"
      variant="ghost"
      onClick={() => {
        setMode("preview");
        setIsImmersive(true);
      }}
      aria-label={copy.framelessView}
      title={copy.framelessView}
    >
      <Maximize2 className="size-3.5" />
    </Button>
  );
  const hostControls = (
    <>
      <Button
        size="icon-sm"
        variant={mode === "source" ? "secondary" : "ghost"}
        onClick={() => setMode(mode === "source" ? "preview" : "source")}
        aria-pressed={mode === "source"}
        aria-label={copy.viewSource}
        title={copy.viewSource}
      >
        <Code2 className="size-3.5" />
      </Button>
      {storage?.storage && records && (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={copy.pageData}
              title={copy.ownData}
            >
              <Database className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-0">
            <ArtifactStorageBar
              transport={records}
              shared={storage.shared}
              text={text}
            />
          </PopoverContent>
        </Popover>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={copy.copyAndDownload}
            title={copy.copyAndDownload}
          >
            <Download className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max max-w-72">
          <DropdownMenuItem onSelect={() => void copySource()}>
            <Copy className="size-3.5" />
            {copied ? copy.copied : copy.copyHtml}
          </DropdownMenuItem>
          {fileLinks.map((file) => (
            <DropdownMenuItem key={file.label} asChild>
              <a
                href={file.href}
                rel="noopener"
                aria-label={formatArtifactText(copy.downloadFile, {
                  name: file.label,
                })}
              >
                <Download className="size-3.5" />
                <span className="truncate">{file.label}</span>
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {framelessButton}
    </>
  );

  return (
    <div className="flex h-full min-h-80 w-full flex-col overflow-hidden bg-background text-foreground">
      {hosted ? (
        toolbar && createPortal(hostControls, toolbar)
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-2">
            <div className="flex items-center gap-1" aria-label="Document view">
              <Button
                size="sm"
                variant={mode === "preview" ? "secondary" : "ghost"}
                onClick={() => setMode("preview")}
                aria-pressed={mode === "preview"}
              >
                <Eye className="size-3.5" />
                Preview
              </Button>
              <Button
                size="sm"
                variant={mode === "source" ? "secondary" : "ghost"}
                onClick={() => setMode("source")}
                aria-pressed={mode === "source"}
              >
                <Code2 className="size-3.5" />
                Source
              </Button>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copySource()}
                aria-label="Copy HTML"
              >
                <Copy className="size-3.5" />
                {copied ? "Copied" : "Copy"}
              </Button>
              {downloadUrl && !downloads.length && (
                <Button size="sm" variant="ghost" asChild>
                  <a href={downloadUrl} aria-label="Download HTML">
                    <Download className="size-3.5" />
                    <span className="hidden sm:inline">Download</span>
                  </a>
                </Button>
              )}
              {framelessButton}
            </div>
          </div>
          <ArtifactFileDownloads files={files} />
        </>
      )}
      {storage?.storage && records && (
        <ArtifactStorageBar
          transport={records}
          shared={storage.shared}
          text={text}
          onlyWhenActionNeeded={hosted}
        />
      )}
      {error && (
        <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {connectionError && (
        <p
          role="alert"
          className="border-b px-4 py-2 text-xs text-muted-foreground"
        >
          {connectionError}
        </p>
      )}
      <div
        ref={stage}
        data-artifact-immersive={isImmersive ? "" : undefined}
        className={
          isImmersive
            ? "fixed inset-0 z-50 m-0 block h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-background p-0 text-foreground"
            : "relative min-h-0 flex-1"
        }
      >
        {isImmersive && (
          // Always present: the page's own pointer and key events never reach
          // this document, so there is no activity to reveal it on. Top centre
          // is clear of the corners games use for score and touch controls.
          <div
            className={`absolute left-1/2 top-[max(0.25rem,env(safe-area-inset-top))] z-20 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/45 p-1 text-white backdrop-blur-sm transition-opacity hover:opacity-100 focus-within:opacity-100 ${handleIdle ? "opacity-35" : "opacity-90"}`}
          >
            <button
              type="button"
              className="grid size-7 place-items-center rounded-full hover:bg-white/20"
              onClick={() => setIsImmersive(false)}
              aria-label={copy.exitFramelessView}
              title={copy.exitFramelessView}
            >
              <Minimize2 className="size-3.5" />
            </button>
            {document.fullscreenEnabled && (
              <button
                type="button"
                className="grid size-7 place-items-center rounded-full hover:bg-white/20"
                onClick={() => void fullscreen()}
                aria-label={
                  isFullscreen ? copy.exitFullscreen : copy.enterFullscreen
                }
                title={
                  isFullscreen ? copy.exitFullscreen : copy.enterFullscreen
                }
              >
                <Expand className="size-3.5" />
              </button>
            )}
          </div>
        )}
        {navigatedAway && mode === "preview" ? (
          <NavigatedAwayNotice onReload={reloadFrame} text={text} />
        ) : (
          <iframe
            key={`${fileUrl}#${frameGeneration}`}
            ref={frame}
            title={title}
            src={artifactRuntimeUrl(fileUrl)}
            sandbox={htmlIframeSandbox(runtime)}
            allow={htmlIframeAllow(runtime)}
            referrerPolicy="no-referrer"
            onLoad={frameLoaded}
            className={`h-full min-h-80 w-full border-0 ${mode === "source" || navigatedAway ? "hidden" : ""}`}
          />
        )}
        {pendingLink && mode === "preview" && (
          <ExternalLinkPrompt
            url={pendingLink}
            onCancel={() => setPendingLink(null)}
            onContinue={() => openLink(pendingLink)}
            text={text}
          />
        )}
        {mode === "source" && (
          <div className="h-full overflow-auto bg-muted/10 p-4">
            {source === null ? (
              <p className="text-sm text-muted-foreground">Loading HTML…</p>
            ) : (
              <>
                {source.length > 1_000_000 && (
                  <p className="mb-3 text-xs text-muted-foreground">
                    Showing the first 1,000,000 characters. Copy and Download
                    include the complete file.
                  </p>
                )}
                <pre className="text-xs leading-6">
                  <code>{source.slice(0, 1_000_000)}</code>
                </pre>
              </>
            )}
          </div>
        )}
      </div>
      {presentation &&
        state &&
        !connectionError &&
        !navigatedAway &&
        mode === "preview" && (
          <div className="border-t bg-muted/20">
            <div className="flex items-center justify-center gap-3 px-3 py-2">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Previous page"
                onClick={() => command("prev")}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span
                className="min-w-16 text-center text-xs tabular-nums"
                aria-live="polite"
              >
                {state.slideIndex + 1} / {state.slideCount}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Next page"
                onClick={() => command("next")}
              >
                <ChevronRight className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Toggle overview"
                onClick={() =>
                  command("overview", { enabled: !state.overview })
                }
              >
                <Grid2X2 className="size-4" />
              </Button>
            </div>
            <div
              className="flex gap-2 overflow-x-auto px-3 pb-3"
              aria-label="Presentation pages"
            >
              {presentation.pages.map((page, index) => {
                const thumbnail = files.find(
                  (file) => file.fileName === page.thumbnail,
                );
                return (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => command("goto", { slideIndex: index })}
                    aria-label={`Go to page ${index + 1}`}
                    aria-current={
                      index === state.slideIndex ? "page" : undefined
                    }
                    className={`w-24 shrink-0 overflow-hidden rounded border text-left text-[10px] ${index === state.slideIndex ? "border-primary ring-1 ring-primary" : "border-border"}`}
                  >
                    {thumbnail?.url && (
                      <img
                        src={thumbnail.url}
                        alt=""
                        className="aspect-video w-full object-cover"
                        loading="lazy"
                        onError={() =>
                          setConnectionError(
                            "A published page image could not be loaded. Reload to check access and version.",
                          )
                        }
                      />
                    )}
                    <span className="block truncate px-2 py-1.5">
                      {index + 1}. {page.title ?? `Page ${index + 1}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
    </div>
  );
}
