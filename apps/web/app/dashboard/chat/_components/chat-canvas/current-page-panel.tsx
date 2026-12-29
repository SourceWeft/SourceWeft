"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { ScanText } from "lucide-react";
import { useTranslations } from "next-intl";
import type {
  CurrentPageCaptureUpload,
  CurrentPageCaptureUploadResponse,
  ToolApprovalResume,
} from "@sourceweft/contracts";
import type { PageReadKind } from "@sourceweft/contracts/on-screen";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { cn } from "@sourceweft/ui-web/lib/utils";
import {
  markPageRequestHandled,
  pageRequestsHandled,
  pinCurrentPage,
  pinForRun,
  requestPageRead,
  runsSentHere,
} from "../../../../../lib/on-screen";
import { toObjectRecord } from "../../../../../lib/records";
import {
  readCurrentPage,
  shouldReadAutomatically,
  skipCurrentPage,
  type CurrentPageItem,
} from "./current-page-request";

/** `auto`: reading by itself, no card; `reading`: reading from the card. */
type Phase = "auto" | "reading" | "sent" | "no_answer" | "failed";

// Per tool call, for the life of the page: a read outlives a remount of the
// panel, and its end (a card after no answer) must still show.
const phases = new Map<string, Phase>();
const phaseListeners = new Set<() => void>();
let phaseVersion = 0;

function setPhase(toolCallId: string, phase: Phase) {
  phases.set(toolCallId, phase);
  phaseVersion += 1;
  for (const listener of phaseListeners) listener();
}

function subscribePhases(listener: () => void) {
  phaseListeners.add(listener);
  return () => void phaseListeners.delete(listener);
}

/** For tests: forget every request's phase. */
export function resetCurrentPagePhasesForTests() {
  phases.clear();
  phaseVersion += 1;
}

/**
 * Answers a waiting `read_current_page` call (#793). The side panel that
 * started the turn reads by itself, once; anywhere else the person gets a card
 * to read the page or skip. Requests are answered one at a time: each answer
 * resumes the turn, and the next one comes back with the turn that follows.
 */
export function CurrentPagePanel({
  answerTimeoutMs,
  canRead,
  className,
  inExtension,
  items,
  onNotWaiting,
  onResume,
  onUpload,
}: {
  answerTimeoutMs?: number;
  canRead: readonly PageReadKind[];
  className?: string;
  inExtension: boolean;
  items: CurrentPageItem[];
  /** The server no longer waits on the request: reload instead of resuming. */
  onNotWaiting: () => void;
  /** `onFailed` is called if the resume itself does not go through. */
  onResume: (input: {
    item: CurrentPageItem;
    resume: ToolApprovalResume;
    onFailed: (error: unknown) => void;
  }) => void;
  onUpload: (
    capture: CurrentPageCaptureUpload,
  ) => Promise<CurrentPageCaptureUploadResponse>;
}) {
  const t = useTranslations("dashboardChatCanvas");
  useSyncExternalStore(
    subscribePhases,
    () => phaseVersion,
    () => 0,
  );

  // Kept in refs so a re-render with new callbacks does not read again.
  const latest = useRef({ onNotWaiting, onResume, onUpload, answerTimeoutMs });
  latest.current = { onNotWaiting, onResume, onUpload, answerTimeoutMs };

  const resume = useCallback(
    (item: CurrentPageItem, answer: ToolApprovalResume) => {
      setPhase(item.request.toolCallId, "sent");
      latest.current.onResume({
        item,
        resume: answer,
        // A resume that did not go through brings the card back, so the
        // person can try again or skip. An ended turn has nothing to resume.
        onFailed: (error) => {
          if (toObjectRecord(error)?.code === "USER_QUESTION_ENDED") return;
          setPhase(item.request.toolCallId, "failed");
        },
      });
    },
    [],
  );

  const read = useCallback(
    async (item: CurrentPageItem, pinId: string, fromCard: boolean) => {
      const { toolCallId } = item.request;
      setPhase(toolCallId, fromCard ? "reading" : "auto");
      const outcome = await readCurrentPage({
        item,
        pinId,
        read: (request) =>
          requestPageRead({
            ...request,
            timeoutMs: latest.current.answerTimeoutMs,
          }),
        upload: (capture) => latest.current.onUpload(capture),
      });
      if (outcome.kind === "no_answer") {
        setPhase(toolCallId, "no_answer");
        return;
      }
      setPhase(toolCallId, "sent");
      if (outcome.kind === "not_waiting") {
        latest.current.onNotWaiting();
        return;
      }
      resume(item, outcome.resume);
    },
    [resume],
  );

  const item = items[0];
  const auto =
    item !== undefined &&
    shouldReadAutomatically({
      item,
      sentHere: runsSentHere(),
      handled: pageRequestsHandled(),
      canRead,
    });

  useEffect(() => {
    if (!item || !auto) return;
    const pinId = pinForRun(item.runKey);
    // StrictMode runs this twice with the same closure: the first run marks
    // the call, so the second must not read again.
    if (!pinId || pageRequestsHandled().has(item.request.toolCallId)) return;
    // Marked before anything is awaited, so no re-render or remount reads
    // the same call twice.
    markPageRequestHandled(item.request.toolCallId);
    void read(item, pinId, false);
  }, [auto, item, read]);

  if (!item || auto) return null;
  const phase = phases.get(item.request.toolCallId);
  // Answered, or being read by itself: the tool row says so.
  if (phase === "sent" || phase === "auto") {
    return null;
  }
  const reading = phase === "reading";
  const canReadHere = inExtension && canRead.includes(item.request.want);

  return (
    <div
      className={cn(
        "border-t border-border/70 bg-background/95 px-4 py-3 shadow-[0_-8px_24px_hsl(var(--background)/0.9)] backdrop-blur",
        className,
      )}
    >
      <div className="mx-auto w-full max-w-4xl space-y-2 rounded-xl border border-border bg-card p-3">
        <div className="flex items-start gap-2">
          <ScanText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium text-foreground">
              {t("currentPage.needsPage")}
            </p>
            <p className="break-words text-sm text-muted-foreground">
              {item.request.reason}
            </p>
            {canReadHere ? (
              phase === "no_answer" ? (
                <p className="text-xs text-muted-foreground">
                  {t("currentPage.noAnswer")}
                </p>
              ) : null
            ) : (
              <p className="text-xs text-muted-foreground">
                {inExtension
                  ? t("currentPage.updateExtension")
                  : t("currentPage.openInSidePanel")}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button
            className="h-8 px-3 text-sm"
            disabled={reading}
            onClick={() => resume(item, skipCurrentPage(item))}
            type="button"
            variant="ghost"
          >
            {t("currentPage.skip")}
          </Button>
          {canReadHere ? (
            <Button
              className="h-8 gap-1.5 px-3 text-sm"
              disabled={reading}
              onClick={() => {
                // The page in front now: the person chose it by pressing.
                const pinId = pinCurrentPage();
                if (!pinId) {
                  // No way to reach the side panel any more.
                  setPhase(item.request.toolCallId, "no_answer");
                  return;
                }
                markPageRequestHandled(item.request.toolCallId);
                void read(item, pinId, true);
              }}
              type="button"
            >
              <ScanText className="size-3.5" />
              {reading ? t("currentPage.reading") : t("currentPage.read")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
