"use client";

import { useCallback, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import type { ThreadRunFailureSummary } from "@sourceweft/contracts/threads";
import type { ActiveThreadRun } from "../chat-stream-runner-control";
import {
  useStreamingAssistantTransientState,
  type ChatMessageItem,
} from "../streaming-assistant-state";
import { contentClient } from "../../../../../lib/sdk";
import {
  createActiveThreadRunPlaceholder,
  dropStaleActiveThreadRunMessages,
  findActiveThreadRunMessage,
  mapThreadMessagesToChatMessages,
  newestServerCursor,
  shouldRetryThreadMessagesLoad,
  THREAD_MESSAGES_INITIAL_PAGE_SIZE,
  THREAD_MESSAGES_LOAD_RETRY_DELAYS_MS,
  waitForThreadMessagesRetry,
} from "./message-normalizers";
import {
  findArtifactOutputMessage,
  mergeCommittedArtifactOutputsIntoMessages,
  mergeCommittedArtifactOutputsIntoStreamingSnapshot,
  type ArtifactOutputReconcileTarget,
} from "./artifact-output-reconcile";

// Caps a reconnect/gap catch-up; a larger gap is finished by the next frame.
const MAX_INCREMENTAL_DRAIN_PAGES = 10;
import type { ThreadStreamActionInput } from "./use-thread-stream-action";

/** Outcome of a full thread reload; "failed" means it gave up retrying. */
export type ThreadMessagesLoadResult = "loaded" | "failed" | "superseded";

type UseThreadMessagesInput = {
  activeThreadRunRef: RefObject<ActiveThreadRun | null>;
  attachedRunKeyRef: RefObject<string | null>;
  clearTerminalLocalRunState: () => void;
  setActiveThreadRun: (run: ActiveThreadRun | null) => void;
  streamThreadActionRef: RefObject<
    ((input: ThreadStreamActionInput) => Promise<void>) | null
  >;
  threadId: string;
  workspaceId: string | null;
};

function normalizeActiveThreadRun(run: ActiveThreadRun): ActiveThreadRun {
  return {
    ...run,
    approvalRequestedAt: run.approvalRequestedAt ?? null,
    approvalExpiresAt: run.approvalExpiresAt ?? null,
  };
}

export function useThreadMessages({
  activeThreadRunRef,
  attachedRunKeyRef,
  clearTerminalLocalRunState,
  setActiveThreadRun,
  streamThreadActionRef,
  threadId,
  workspaceId,
}: UseThreadMessagesInput) {
  const t = useTranslations("dashboardChat");
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [failureState, setFailureState] = useState<{
    workspaceId: string | null;
    threadId: string;
    failure: ThreadRunFailureSummary | null;
  } | null>(null);
  const setLatestRunFailure = useCallback(
    (failure: ThreadRunFailureSummary | null) => {
      setFailureState({ workspaceId, threadId, failure });
    },
    [workspaceId, threadId],
  );
  const scopedFailure =
    failureState?.workspaceId === workspaceId &&
    failureState.threadId === threadId
      ? failureState.failure
      : null;
  // A live stream can already render its local error message before any
  // assistant row exists. Show the server summary once, including after reload.
  const latestRunFailure =
    scopedFailure &&
    !messages.some((message) => {
      const run = message.metadata.threadRun;
      return (
        message.role === "assistant" &&
        message.metadata.isError === true &&
        run !== null &&
        typeof run === "object" &&
        "idempotencyKey" in run &&
        run.idempotencyKey === scopedFailure.idempotencyKey
      );
    })
      ? scopedFailure
      : null;
  const { mergeStreamingAssistantIntoMessages, setStreamingAssistantSnapshot } =
    useStreamingAssistantTransientState();
  const [olderMessagesCursor, setOlderMessagesCursor] = useState<string | null>(
    null,
  );
  // Server-computed, pagination-independent browser signal for the whole thread
  // (a browser selected OR used, resolved through the root chat for a sub-agent
  // child chat). `undefined` means the server has not told us yet — an older
  // backend that omits the field, or before the first load — in which case the
  // chat view falls back to its loaded-tool-call scan (Issue #810, I3). Only
  // ever overwritten by a defined server value, so a later cursor read never
  // clobbers a known signal back to unknown.
  const [threadUsedBrowser, setThreadUsedBrowser] = useState<
    boolean | undefined
  >(undefined);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false);
  const loadedThreadMessagesKeyRef = useRef<string | null>(null);
  // The workspace/thread whose active-run lookup has settled (loaded or gave
  // up). Until a full load settles for the current thread, whether a run is
  // active is unknown: the composer must not offer Send for a thread that may
  // be running (see resolveComposerRunControl). Derived per key, so a thread
  // or workspace change is "unknown" again from its first render.
  const activeRunLookupKey = `${workspaceId ?? ""}:${threadId}`;
  const [settledActiveRunLookupKey, setSettledActiveRunLookupKey] = useState<
    string | null
  >(null);
  const isActiveRunLookupPending =
    settledActiveRunLookupKey !== activeRunLookupKey;
  const threadMessagesLoadGenerationRef = useRef(0);
  // Forward-cursor watermark of the newest RAW server message rendered, used to
  // incrementally append newer messages on a room 'message' frame instead of
  // replacing the whole list. Sourced only from server responses.
  const newestMessageCursorRef = useRef<string | null>(null);
  const isAppendingRef = useRef(false);

  const reconcileCommittedArtifactOutputs = useCallback(
    async (target: ArtifactOutputReconcileTarget) => {
      if (!workspaceId || (!target.assistantMessageId && !target.runId)) {
        return;
      }
      const loadGeneration = threadMessagesLoadGenerationRef.current;
      try {
        // The forward cursor only discovers newly-created rows. Artifact output
        // updates an existing assistant message, so fetch the bounded newest
        // page and merge only its immutable committed blocks into local state.
        const result = await contentClient.listThreadMessages(
          workspaceId,
          threadId,
          {
            include: "metadata,contentJson,citations",
            limit: THREAD_MESSAGES_INITIAL_PAGE_SIZE,
          },
        );
        if (threadMessagesLoadGenerationRef.current !== loadGeneration) {
          return;
        }
        const authoritative = findArtifactOutputMessage({
          messages: mapThreadMessagesToChatMessages(result.items),
          target,
        });
        if (!authoritative) {
          return;
        }
        setMessages((current) =>
          mergeCommittedArtifactOutputsIntoMessages({
            authoritative,
            current,
            target,
          }),
        );
        setStreamingAssistantSnapshot((current) =>
          mergeCommittedArtifactOutputsIntoStreamingSnapshot({
            authoritative,
            current,
            target,
          }),
        );
      } catch {
        // NotifyHub is a wake-up, not the source of truth. The next room
        // heartbeat/resync/terminal reconcile retries this bounded REST read.
      }
    },
    [setStreamingAssistantSnapshot, threadId, workspaceId],
  );

  // Full reload that reports its outcome (attach recovery needs to know a
  // reload gave up); `loadThreadMessages` below is the plain void form.
  const loadThreadMessagesWithResult =
    useCallback(async (): Promise<ThreadMessagesLoadResult> => {
      const loadGeneration = threadMessagesLoadGenerationRef.current + 1;
      threadMessagesLoadGenerationRef.current = loadGeneration;

      if (!workspaceId) {
        loadedThreadMessagesKeyRef.current = null;
        newestMessageCursorRef.current = null;
        setMessages([]);
        setLatestRunFailure(null);
        setStreamingAssistantSnapshot(null);
        clearTerminalLocalRunState();
        setOlderMessagesCursor(null);
        setThreadUsedBrowser(undefined);
        setSettledActiveRunLookupKey(activeRunLookupKey);
        return "loaded";
      }

      const threadMessagesKey = `${workspaceId}:${threadId}`;

      for (
        let attempt = 0;
        attempt <= THREAD_MESSAGES_LOAD_RETRY_DELAYS_MS.length;
        attempt += 1
      ) {
        try {
          const [messagesResult, activeRunResult] = await Promise.all([
            contentClient.listThreadMessages(workspaceId, threadId, {
              include: "metadata,contentJson,citations",
              limit: THREAD_MESSAGES_INITIAL_PAGE_SIZE,
            }),
            contentClient.getActiveThreadRun(workspaceId, threadId),
          ]);
          let serverMessages = mapThreadMessagesToChatMessages(
            messagesResult.items,
          );
          const activeRun = activeRunResult.threadRun;

          if (threadMessagesLoadGenerationRef.current !== loadGeneration) {
            return "superseded";
          }

          setLatestRunFailure(
            activeRun ? null : (activeRunResult.latestFailure ?? null),
          );

          loadedThreadMessagesKeyRef.current = threadMessagesKey;
          // Watermark from the raw server page (the newest 80), never from
          // rendered/optimistic messages.
          newestMessageCursorRef.current = newestServerCursor(
            messagesResult.items,
          );
          setOlderMessagesCursor(messagesResult.nextCursor ?? null);
          // Committed in the same batch as the messages, so an existing browser
          // thread is guarded from first paint — never a frame where the
          // messages are present but the signal is still unknown.
          setThreadUsedBrowser(messagesResult.threadUsedBrowser);
          const runningRun = activeRun
            ? normalizeActiveThreadRun(activeRun)
            : null;
          let runningAssistant: {
            message: ChatMessageItem;
            run: ActiveThreadRun;
          } | null = findActiveThreadRunMessage(serverMessages, runningRun);
          const matchedRunningAssistant = runningAssistant;
          if (runningRun && !runningAssistant) {
            const latestUserMessage = [...serverMessages]
              .reverse()
              .find((message) => message.role === "user");
            const placeholder = createActiveThreadRunPlaceholder({
              run: runningRun,
              latestUserMessageId: latestUserMessage?.id ?? null,
            });
            serverMessages = [...serverMessages, placeholder];
            runningAssistant = { message: placeholder, run: runningRun };
          }
          const resolvedRunningRun = matchedRunningAssistant?.run ?? runningRun;
          setActiveThreadRun(resolvedRunningRun);
          // Same batch as the active run, so the composer goes straight from
          // pending Stop to Stop (run found) or Send (none), never via Send.
          setSettledActiveRunLookupKey(activeRunLookupKey);
          setMessages(serverMessages);
          setStreamingAssistantSnapshot(null);
          if (!resolvedRunningRun) {
            clearTerminalLocalRunState();
          }
          if (
            resolvedRunningRun &&
            resolvedRunningRun.status !== "waiting_for_approval" &&
            runningAssistant &&
            resolvedRunningRun.idempotencyKey !== attachedRunKeyRef.current
          ) {
            attachedRunKeyRef.current = resolvedRunningRun.idempotencyKey;
            void streamThreadActionRef.current?.({
              mode: resolvedRunningRun.mode ?? "send",
              durableRunKey: resolvedRunningRun.idempotencyKey,
              attachOnly: true,
              // Keep the run attributed to its initiator so following another
              // member's run does not lock our composer (owner-aware gating).
              runOwnerUserId: resolvedRunningRun.userId ?? null,
              assistantMessageId: runningAssistant.message.id,
              baseMessages: serverMessages,
              // A reload attach: a transport failure keeps the run and is
              // recovered (see attach-reattach.ts) instead of failing the turn.
              reattachOnFailure: true,
            });
          }
          return "loaded";
        } catch (error) {
          if (threadMessagesLoadGenerationRef.current !== loadGeneration) {
            return "superseded";
          }

          const retryDelay = THREAD_MESSAGES_LOAD_RETRY_DELAYS_MS[attempt];
          if (
            retryDelay === undefined ||
            !shouldRetryThreadMessagesLoad(error)
          ) {
            if (loadedThreadMessagesKeyRef.current !== threadMessagesKey) {
              setMessages([]);
              setStreamingAssistantSnapshot(null);
              setOlderMessagesCursor(null);
              setThreadUsedBrowser(undefined);
            }
            // Gave up: settle rather than block the composer forever. The
            // thread's reload/retry UX applies, and a send that races a
            // still-active run hits the server's one-run-per-thread backstop.
            setSettledActiveRunLookupKey(activeRunLookupKey);
            return "failed";
          }

          await waitForThreadMessagesRetry(retryDelay);
          if (threadMessagesLoadGenerationRef.current !== loadGeneration) {
            return "superseded";
          }
        }
      }
      setSettledActiveRunLookupKey(activeRunLookupKey);
      return "failed";
    }, [
      activeRunLookupKey,
      attachedRunKeyRef,
      clearTerminalLocalRunState,
      setActiveThreadRun,
      setLatestRunFailure,
      setStreamingAssistantSnapshot,
      streamThreadActionRef,
      threadId,
      workspaceId,
    ]);
  const loadThreadMessages = useCallback(async () => {
    await loadThreadMessagesWithResult();
  }, [loadThreadMessagesWithResult]);

  // A local send has just put its optimistic messages in the list and owns the
  // run's stream from here on. A full reload that started before the send
  // (the room's debounced refetch, a concurrent bootstrap load) read the
  // server before the turn existed; letting it land would replace the
  // optimistic user message with an empty page and, once the run exists
  // server-side, attach a second stream writing the same assistant message
  // (Issue #849). Marking it superseded makes it discard its result. The run is
  // now known (this tab started it), so the lookup is settled too.
  const supersedeInFlightThreadMessageLoads = useCallback(() => {
    threadMessagesLoadGenerationRef.current += 1;
    setSettledActiveRunLookupKey(activeRunLookupKey);
  }, [activeRunLookupKey]);

  // Incremental forward sync: on a room 'message' frame, append messages newer
  // than the watermark instead of replacing the whole list. Idle-only (the
  // caller gates on no active run), single-flight, bounded, generation-guarded,
  // with a full-reload fallback. No watermark yet → fall back to a full load.
  const appendNewerThreadMessages = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    // Idle-only: never merge into the list while a run is active (an optimistic
    // send in flight), or a committed server copy could duplicate/reorder the
    // temp rows until stream reconciliation. The next post-run frame re-drains.
    if (activeThreadRunRef.current != null) {
      return;
    }
    const cursor = newestMessageCursorRef.current;
    if (!cursor) {
      await loadThreadMessages();
      return;
    }
    if (isAppendingRef.current) {
      return;
    }
    isAppendingRef.current = true;
    const loadGeneration = threadMessagesLoadGenerationRef.current;
    try {
      let after = cursor;
      for (let page = 0; page < MAX_INCREMENTAL_DRAIN_PAGES; page += 1) {
        const result = await contentClient.listThreadMessages(
          workspaceId,
          threadId,
          {
            after,
            include: "metadata,contentJson,citations",
            limit: THREAD_MESSAGES_INITIAL_PAGE_SIZE,
          },
        );
        // A thread switch (or full reload) superseded us mid-drain.
        if (threadMessagesLoadGenerationRef.current !== loadGeneration) {
          return;
        }
        // A run started mid-drain: bail WITHOUT advancing the watermark so the
        // unmerged page re-drains once idle again (advancing + skipping the
        // merge would drop those messages until a full reload).
        if (activeThreadRunRef.current != null) {
          return;
        }
        if (result.items.length === 0) {
          break;
        }
        const nextWatermark = newestServerCursor(result.items);
        if (nextWatermark) {
          newestMessageCursorRef.current = nextWatermark;
          after = nextWatermark;
        }
        // Keep the guard signal fresh if a browser was first used mid-session:
        // only overwrite when the server actually returned it.
        if (typeof result.threadUsedBrowser === "boolean") {
          setThreadUsedBrowser(result.threadUsedBrowser);
        }
        const newItems = mapThreadMessagesToChatMessages(result.items);
        setMessages((current) => {
          // Server copies win on id collision (listed last in the Map).
          const mergedById = new Map(
            [...current, ...newItems].map((message) => [message.id, message]),
          );
          return dropStaleActiveThreadRunMessages(
            Array.from(mergedById.values()).sort(
              (left, right) =>
                new Date(left.createdAt).getTime() -
                new Date(right.createdAt).getTime(),
            ),
          );
        });
        if (!result.nextCursor) {
          break;
        }
      }
    } catch {
      await loadThreadMessages();
    } finally {
      isAppendingRef.current = false;
    }
  }, [activeThreadRunRef, loadThreadMessages, threadId, workspaceId]);

  const loadOlderThreadMessages = useCallback(async () => {
    if (!workspaceId || !olderMessagesCursor || isLoadingOlderMessages) {
      return;
    }

    setIsLoadingOlderMessages(true);
    try {
      const result = await contentClient.listThreadMessages(
        workspaceId,
        threadId,
        {
          cursor: olderMessagesCursor,
          include: "metadata,contentJson,citations",
          limit: THREAD_MESSAGES_INITIAL_PAGE_SIZE,
        },
      );
      const olderMessages = mapThreadMessagesToChatMessages(result.items);
      setMessages((current) => {
        const mergedById = new Map(
          [...olderMessages, ...current].map((message) => [
            message.id,
            message,
          ]),
        );
        return dropStaleActiveThreadRunMessages(
          Array.from(mergedById.values()).sort(
            (left, right) =>
              new Date(left.createdAt).getTime() -
              new Date(right.createdAt).getTime(),
          ),
        );
      });
      setOlderMessagesCursor(result.nextCursor ?? null);
      if (typeof result.threadUsedBrowser === "boolean") {
        setThreadUsedBrowser(result.threadUsedBrowser);
      }
    } catch {
      toast.error(t("toasts.earlierMessagesLoadFailed"));
    } finally {
      setIsLoadingOlderMessages(false);
    }
  }, [isLoadingOlderMessages, olderMessagesCursor, threadId, workspaceId, t]);

  return {
    appendNewerThreadMessages,
    isActiveRunLookupPending,
    isLoadingOlderMessages,
    loadOlderThreadMessages,
    loadThreadMessages,
    loadThreadMessagesWithResult,
    mergeStreamingAssistantIntoMessages,
    messages,
    latestRunFailure,
    setLatestRunFailure,
    olderMessagesCursor,
    threadUsedBrowser,
    reconcileCommittedArtifactOutputs,
    setMessages,
    setStreamingAssistantSnapshot,
    supersedeInFlightThreadMessageLoads,
  };
}
