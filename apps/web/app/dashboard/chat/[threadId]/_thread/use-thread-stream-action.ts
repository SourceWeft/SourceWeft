"use client";
import {
  isUserPausedFinishReason,
  TOOL_STOPPED_BY_USER_ERROR,
} from "@sourceweft/contracts";
import {
  agentRunStopMetadata,
  agentRunProgressMetadata,
} from "../agent-run-stop-metadata";
import { sanitizeClientErrorMessage } from "../../_components/chat-canvas/client-error-message";

import { useCallback } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import type { OnScreen } from "@sourceweft/contracts/on-screen";
import { type ToolApprovalResume } from "@sourceweft/sdk";
import type { ByokModelSelection } from "../../_components/byok-state";
import {
  buildChatToolsRequest,
  type ChatSendInput,
  type LiveToolConfirmation,
  type PromptThinkingSettings,
  type ThinkingStepRecord,
  type ToolCallRecord,
} from "../../_components/chat-canvas";
import type {
  ModelType,
  SelectedModels,
} from "../../_components/model-catalog-utils";
import {
  expandSelectedSources,
  type SourceItem,
} from "../../_components/source-types";
import { contentClient } from "../../../../../lib/sdk";
import { noteRunSentHere } from "../../../../../lib/on-screen";
import { runChatStream } from "../chat-stream-runner";
import type { RequestThinkingConfig } from "../streaming-request-body";
import type {
  ChatMessageItem,
  StreamingAssistantSnapshot,
} from "../streaming-assistant-state";
import { createStreamingRenderBuffer } from "../streaming-render-buffer";
import {
  appendReasoningChunk,
  createDurableRunKey,
  getDisplayErrorMessage,
  hasRenderBlocksMetadata,
  isCompletedArtifactToolCall,
  isCompletedWorkfileWriteToolCall,
  isRunAlreadyActiveStreamError,
  isTransientStreamRequestFailure,
  mergeThinkingStepRecords,
  normalizeCitationRecords,
  normalizeModelReasoningSegmentRecord,
  normalizeThinkingStepRecord,
  normalizeThreadCommandRequest,
  resolveRenderBlocksFromMetadata,
  resolveThinkingStepsFromMetadata,
  resolveTracePartsFromMetadata,
  resolveTracePartToolConfirmations,
  resolveToolConfirmationCalls,
  resolveToolCallFromStreamEvent,
  resolveToolCallsFromMetadata,
  shouldRenderToolCall,
  STREAM_RENDER_KEY,
  STREAM_TEXT_INTERRUPTED_KEY,
  STREAM_TEXT_PAUSED_KEY,
  throwStreamRequestError,
  toNullableString,
  toObjectRecord,
} from "./message-normalizers";
import {
  resolveMessageEffectiveSourceIds,
  resolveMessageSourceIds,
} from "./message-groups";
import { restoreWebPages } from "./web-page-send";
import {
  resolveAttachOnlyAssistantMessage,
  resolveClientTimezone,
} from "./thread-utils";
import type { ActiveThreadRun } from "../chat-stream-runner-control";
import type { AttachReattachScheduler } from "./attach-reattach";
import { mergeCommittedArtifactOutputsIntoMessage } from "./artifact-output-reconcile";
import { useLocalConversationStatus } from "../../_components/local-conversation-status";
import { reportLocalAvailabilityError } from "../../../../../lib/local-availability-events";

export type ThreadStreamActionInput = {
  onAccepted?: () => void;
  onBlocked?: (message: string) => void;
  mode: "send" | "refresh" | "edit" | "resume";
  content?: string;
  mentionedSourceIds?: string[];
  sourceIds?: string[];
  sourceSelectionRevision?: number;
  skillIds?: string[];
  tools?: ChatSendInput["tools"];
  images?: ChatSendInput["images"];
  webPages?: ChatSendInput["webPages"];
  webPagesKey?: ChatSendInput["webPagesKey"];
  /** What the person had on screen when they pressed send. */
  onScreen?: OnScreen;
  command?: ChatSendInput["command"];
  invocation?: ChatSendInput["invocation"];
  userMessageId?: string | null;
  assistantMessageId?: string | null;
  thinking?: RequestThinkingConfig;
  searchEnabled?: boolean;
  byokSelections?: Partial<Record<ModelType, ByokModelSelection | null>>;
  durableRunKey?: string;
  attachOnly?: boolean;
  // Set by the reload path (loadThreadMessages) on its attach: a transport
  // failure of that attach — network/5xx, an SSE error without a finish, or an
  // end-of-stream without a finish — keeps the run and is recovered by
  // attachReattach instead of failing the turn. Other attaches (e.g. the
  // tool-approval resume) keep the ordinary error behaviour.
  reattachOnFailure?: boolean;
  // Called when the send hit the server's 409 one-run-per-thread backstop, so
  // the caller can re-queue it (the composer is not restored / no toast).
  onRunAlreadyActive?: () => void;
  // Initiator of the run being started/attached. Set when attaching to another
  // member's run so the local active-run keeps their id (and does not lock our
  // composer). Omitted for our own sends, which default to the current user.
  runOwnerUserId?: string | null;
  baseMessages?: ChatMessageItem[];
  resolvedConfirmationIds?: string[];
  toolApprovalResume?: ToolApprovalResume | null;
  /** Called when the request fails for good (not a recoverable attach). */
  onFailed?: (error: unknown) => void;
};

type UseThreadStreamActionInput = {
  // Recovery for attach-only streams that fail in transport (see
  // attach-reattach.ts). Required so such a failure is never silently final.
  attachReattach: Pick<
    AttachReattachScheduler,
    | "handleAttachFailure"
    | "noteAttachProgress"
    | "noteAttachSucceeded"
    | "noteStreamStart"
  >;
  catalogKindEnabled: Record<ModelType, boolean>;
  clearAttachedRunKeyIfCurrent: (durableRunKey: string) => void;
  clearEditingState: () => void;
  clearRunIfCurrent: (durableRunKey: string) => void;
  librarySources: SourceItem[];
  loadThreadMessages: () => Promise<void>;
  currentUserId: string | null;
  markRunStarted: (input: {
    idempotencyKey: string;
    status: "running";
    mode?: "send" | "refresh" | "edit" | "resume";
    userId?: string | null;
  }) => void;
  markRunTerminal: (input: {
    attachFailed?: boolean;
    detachedWithoutFinish: boolean;
    durableRunKey: string;
    waitingForApproval?: boolean;
  }) => void;
  messages: ChatMessageItem[];
  onToolConfirmationRequested?: (input: {
    assistantMessageId: string | null;
    liveConfirmations: LiveToolConfirmation[];
    mode: "send" | "refresh" | "edit" | "resume";
    runKey: string;
    threadRunId: string | null;
  }) => void;
  searchEnabled: boolean;
  selectedByokModels: Partial<Record<ModelType, ByokModelSelection | null>>;
  selectedModels: SelectedModels;
  setArtifactsRefreshKey: (updater: (value: number) => number) => void;
  setComposerInitialInput: (value: string) => void;
  setComposerResetKey: (updater: (value: number) => number) => void;
  setMessages: (
    updater: (messages: ChatMessageItem[]) => ChatMessageItem[],
  ) => void;
  setStreamingAssistantSnapshot: (
    snapshot:
      | StreamingAssistantSnapshot
      | ((
          current: StreamingAssistantSnapshot | null,
        ) => StreamingAssistantSnapshot | null)
      | null,
  ) => void;
  setWorkfilesRefreshKey: (updater: (value: number) => number) => void;
  streamWithSelectedLlm: boolean;
  /**
   * Called when a local send/edit/refresh puts optimistic messages in the list,
   * so a full reload that started earlier cannot overwrite them (Issue #849).
   */
  supersedeInFlightThreadMessageLoads?: () => void;
  thinkingSettings: PromptThinkingSettings;
  threadId: string;
  updateChatSourceCount: (threadId: string, sourceCount: number) => void;
  updateChatTitle: (threadId: string, title: string) => void;
  updateActiveRunIfCurrent: (
    durableRunKey: string,
    updater: (run: ActiveThreadRun) => ActiveThreadRun,
  ) => void;
  workspaceId: string | null | undefined;
};

function appendResumeContinuationSeparator(content: string) {
  return content.length > 0 && !content.endsWith("\n")
    ? `${content}\n`
    : content;
}

function normalizeActiveThreadRun(run: ActiveThreadRun): ActiveThreadRun {
  return {
    ...run,
    approvalRequestedAt: run.approvalRequestedAt ?? null,
    approvalExpiresAt: run.approvalExpiresAt ?? null,
  };
}

export function useThreadStreamAction({
  attachReattach,
  catalogKindEnabled,
  clearAttachedRunKeyIfCurrent,
  clearEditingState,
  clearRunIfCurrent,
  currentUserId,
  librarySources,
  loadThreadMessages,
  markRunStarted,
  markRunTerminal,
  messages,
  onToolConfirmationRequested,
  searchEnabled,
  selectedByokModels,
  selectedModels,
  setArtifactsRefreshKey,
  setComposerInitialInput,
  setComposerResetKey,
  setMessages,
  setStreamingAssistantSnapshot,
  setWorkfilesRefreshKey,
  streamWithSelectedLlm,
  supersedeInFlightThreadMessageLoads,
  thinkingSettings,
  threadId,
  updateActiveRunIfCurrent,
  updateChatSourceCount,
  updateChatTitle,
  workspaceId,
}: UseThreadStreamActionInput) {
  const t = useTranslations("dashboardChat");
  const tErrors = useTranslations("dashboardChatCanvas");
  const localStatus = useLocalConversationStatus(workspaceId, threadId);
  const streamThreadAction = useCallback(
    async (input: ThreadStreamActionInput) => {
      if (!workspaceId) {
        input.onBlocked?.(t("toasts.workspaceNotReady"));
        return;
      }
      if (!input.attachOnly && !localStatus.ready) {
        input.onBlocked?.(
          localStatus.message ?? t("toasts.computerUnavailable"),
        );
        toast.error(localStatus.message ?? t("toasts.computerUnavailable"));
        return;
      }

      const durableRunKey = input.durableRunKey ?? createDurableRunKey();
      const recoverableAttach =
        input.attachOnly === true && input.reattachOnFailure === true;
      attachReattach.noteStreamStart(durableRunKey, input.attachOnly === true);
      markRunStarted({
        idempotencyKey: durableRunKey,
        status: "running",
        mode: input.mode,
        // Attribute the run so the composer's owner-aware lock can tell a
        // followed (another member's) run from our own. Attach passes the
        // followed run's initiator; our own sends fall back to the current user.
        userId: input.runOwnerUserId ?? currentUserId,
      });
      clearEditingState();

      const now = Date.now();
      const messageSnapshot = input.baseMessages ?? messages;
      const latestUserMessage = [...messageSnapshot]
        .reverse()
        .find((message) => message.role === "user");
      const latestAssistantMessage = [...messageSnapshot]
        .reverse()
        .find((message) => message.role === "assistant");
      // The side panel reads the page by itself only for runs this page
      // started: a send pinned when pressed, or a resume of such a run.
      if (!input.attachOnly || input.toolApprovalResume) {
        const resumed = input.toolApprovalResume
          ? messageSnapshot.find(
              (message) => message.id === input.assistantMessageId,
            )
          : undefined;
        noteRunSentHere(durableRunKey, {
          onScreen: input.onScreen,
          resumedRunKey: toNullableString(
            toObjectRecord(resumed?.metadata?.threadRun)?.idempotencyKey,
          ),
        });
      }
      const attachOnlyAssistantMessage = input.attachOnly
        ? resolveAttachOnlyAssistantMessage({
            assistantMessageId: input.assistantMessageId,
            messages: messageSnapshot,
          })
        : null;

      const temporaryMessages: ChatMessageItem[] = [];
      let tempUserId: string | null = null;
      const temporaryImageParts =
        input.images?.map((image, index) => ({
          type: "image" as const,
          id: `temp-image-${now}-${index}`,
          fileName: image.fileName ?? `image-${index + 1}`,
          mimeType: image.mimeType ?? "image/png",
          sizeBytes: image.sizeBytes ?? 0,
          width: image.width ?? null,
          height: image.height ?? null,
          url: image.dataUrl,
        })) ?? [];
      const temporaryWebPageParts =
        input.webPages?.map((page, index) => ({
          ...page,
          type: "web_page" as const,
          id: `temp-web-page-${now}-${index}`,
        })) ?? [];

      if (
        !input.attachOnly &&
        (input.mode === "send" || input.mode === "edit")
      ) {
        tempUserId = `temp-user-${now}`;
        const localEffectiveSourceIds = expandSelectedSources(
          librarySources,
          input.sourceIds ?? [],
        ).map((source) => source.id);
        temporaryMessages.push({
          id: tempUserId,
          role: "user",
          content: input.content ?? "",
          contentJson: {
            version: 1,
            parts: [
              ...(input.content?.trim()
                ? [{ type: "text" as const, text: input.content }]
                : []),
              ...temporaryImageParts,
              ...temporaryWebPageParts,
            ],
          },
          parentMessageId:
            input.mode === "edit"
              ? (input.userMessageId ?? latestUserMessage?.id ?? null)
              : null,
          metadata: {
            ...(input.mentionedSourceIds && input.mentionedSourceIds.length > 0
              ? { mentionedSourceIds: input.mentionedSourceIds }
              : {}),
            ...(input.mentionedSourceIds && input.mentionedSourceIds.length > 0
              ? { effectiveMentionedSourceIds: input.mentionedSourceIds }
              : {}),
            ...(input.sourceIds ? { sourceIds: input.sourceIds } : {}),
            ...(input.sourceSelectionRevision !== undefined
              ? { sourceSelectionRevision: input.sourceSelectionRevision }
              : {}),
            ...(localEffectiveSourceIds.length > 0
              ? { effectiveSourceIds: localEffectiveSourceIds }
              : {}),
            skillIds: input.skillIds ?? [],
            tools: buildChatToolsRequest({
              invokedSkillIds: input.tools?.invokedSkillIds,
              skillIds: input.skillIds ?? [],
              searchEnabled: input.searchEnabled ?? searchEnabled,
              tools: input.tools,
            }),
            ...(input.command ? { command: input.command } : {}),
            ...(input.invocation ? { invocation: input.invocation } : {}),
            versionOf:
              input.mode === "edit"
                ? (input.userMessageId ?? latestUserMessage?.id ?? null)
                : null,
          },
          createdAt: new Date(now).toISOString(),
        });
      }

      const tempAssistantId = `temp-assistant-${now + 1}`;
      const tempAssistantRenderKey = tempAssistantId;
      if (!input.attachOnly) {
        temporaryMessages.push({
          id: tempAssistantId,
          role: "assistant",
          content: "",
          contentJson: {},
          parentMessageId:
            input.mode === "send"
              ? null
              : (input.assistantMessageId ??
                latestAssistantMessage?.id ??
                null),
          metadata: {
            userMessageId:
              tempUserId ??
              input.userMessageId ??
              latestUserMessage?.id ??
              null,
            versionOf:
              input.mode === "send"
                ? null
                : (input.assistantMessageId ??
                  latestAssistantMessage?.id ??
                  null),
            toolCalls: [],
            thinkingSteps: [],
            renderBlocks: [],
            threadRun: {
              idempotencyKey: durableRunKey,
              status: "running",
              mode: input.mode,
            },
            [STREAM_RENDER_KEY]: tempAssistantRenderKey,
          },
          createdAt: new Date(now + 1).toISOString(),
        });
      }

      if (temporaryMessages.length > 0) {
        supersedeInFlightThreadMessageLoads?.();
        setMessages((previous) => [...previous, ...temporaryMessages]);
      }

      if (!input.attachOnly && input.mode !== "refresh") {
        setComposerInitialInput("");
        setComposerResetKey((value) => value + 1);
      }

      let persistedUserMessageId = tempUserId ?? input.userMessageId ?? null;
      let createdUserMessageId: string | null = tempUserId;
      let persistedAssistantMessageId: string | null = null;
      let preparedThreadRunId: string | null = null;
      let hasServerPersistedAssistantMessage = false;
      const streamToolCallsById = new Map<string, ToolCallRecord>();
      const streamThinkingStepsById = new Map<string, ThinkingStepRecord>();
      const streamRenderBuffer = createStreamingRenderBuffer({
        maxDeltaBatchChars: 800,
      });
      const refreshedWorkfileToolIds = new Set<string>();
      const refreshedArtifactToolIds = new Set<string>();
      let streamingAssistantMessageId = input.attachOnly
        ? (attachOnlyAssistantMessage?.id ??
          input.assistantMessageId ??
          tempAssistantId)
        : tempAssistantId;
      const streamingAssistantMessageIds = new Set<string>([
        streamingAssistantMessageId,
      ]);
      let preparedEffectiveSourceIds: string[] | null = null;
      let assistantText = "";
      let latestAssistantMessageContent = "";
      let streamError: Error | null = null;
      let receivedFinishEvent = false;
      let waitingForApproval = false;
      let detachedWithoutFinish = false;
      let attachFailed = false;
      // For a recoverable attach: the assistant message as it was before a
      // server `error` event marked it, so an error that turns out to be an
      // attach failure (no finish follows) can be undone. Held in an object so
      // closure writes are not narrowed away.
      const attachRecovery: {
        preErrorMessage: ChatMessageItem | null;
        progressNoted: boolean;
      } = { preErrorMessage: null, progressNoted: false };
      let suppressErrorToast = false;
      let streamingAssistantMessage =
        messageSnapshot.find(
          (message) => message.id === streamingAssistantMessageId,
        ) ??
        temporaryMessages.find(
          (message) => message.id === streamingAssistantMessageId,
        ) ??
        attachOnlyAssistantMessage ??
        null;

      if (input.attachOnly && attachOnlyAssistantMessage) {
        const shouldSeedAttachContent = input.mode === "resume";
        const seededAttachContent = shouldSeedAttachContent
          ? appendResumeContinuationSeparator(
              attachOnlyAssistantMessage.content,
            )
          : "";
        assistantText = shouldSeedAttachContent ? seededAttachContent : "";
        latestAssistantMessageContent = shouldSeedAttachContent
          ? seededAttachContent
          : attachOnlyAssistantMessage.content;
        const persistedToolCalls = resolveToolCallsFromMetadata(
          attachOnlyAssistantMessage.metadata,
        );
        resolveToolConfirmationCalls(
          persistedToolCalls,
          input.resolvedConfirmationIds,
          input.toolApprovalResume,
        ).forEach((toolCall) => {
          streamToolCallsById.set(toolCall.id, toolCall);
        });
        const traceParts = resolveTracePartToolConfirmations(
          resolveTracePartsFromMetadata(attachOnlyAssistantMessage.metadata),
          input.resolvedConfirmationIds,
          input.toolApprovalResume,
          persistedToolCalls,
        );
        resolveThinkingStepsFromMetadata(
          attachOnlyAssistantMessage.metadata,
        ).forEach((step) => {
          streamThinkingStepsById.set(step.id, step);
        });
        const hasExplicitRenderBlocks = hasRenderBlocksMetadata(
          attachOnlyAssistantMessage.metadata,
        );
        const explicitRenderBlocks = hasExplicitRenderBlocks
          ? resolveRenderBlocksFromMetadata(attachOnlyAssistantMessage.metadata)
          : [];
        const existingRenderBlocks = resolveRenderBlocksFromMetadata(
          attachOnlyAssistantMessage.metadata,
          { content: latestAssistantMessageContent },
        );
        // A resume attach streams only the resumed run, so it continues from
        // the persisted blocks. Any other attach is a reload: the server
        // replays the run's event log from offset 0 (`attachRunEvents`), which
        // rebuilds every text, reasoning and tool block, so seeding those too
        // renders each one twice (Issue #357). Committed artifact outputs are
        // not stream events and carry over.
        const seededRenderBlocks = shouldSeedAttachContent
          ? existingRenderBlocks
          : existingRenderBlocks.filter(
              (block) => block.type === "artifact_output",
            );
        streamRenderBuffer.replaceRenderBlocks(
          seededRenderBlocks.length > 0
            ? seededRenderBlocks
            : shouldSeedAttachContent && seededAttachContent.length > 0
              ? [
                  {
                    id: `stream-text-${attachOnlyAssistantMessage.id}`,
                    type: "text" as const,
                    text: seededAttachContent,
                  },
                ]
              : [],
        );
        if (
          explicitRenderBlocks.length > 0 &&
          seededAttachContent.length > attachOnlyAssistantMessage.content.length
        ) {
          streamRenderBuffer.appendText(
            seededAttachContent.slice(
              attachOnlyAssistantMessage.content.length,
            ),
          );
        }
        if (shouldSeedAttachContent || traceParts.length > 0) {
          const nextMetadata = { ...attachOnlyAssistantMessage.metadata };
          if (shouldSeedAttachContent) {
            nextMetadata.renderBlocks =
              streamRenderBuffer.snapshotRenderBlocks();
          }
          if (traceParts.length > 0) {
            nextMetadata.traceParts = traceParts;
            nextMetadata.toolCalls = [...streamToolCallsById.values()].filter(
              (toolCall) =>
                shouldRenderToolCall(toolCall, [
                  ...streamThinkingStepsById.values(),
                ]),
            );
          }
          streamingAssistantMessage = {
            ...attachOnlyAssistantMessage,
            content: shouldSeedAttachContent
              ? seededAttachContent
              : attachOnlyAssistantMessage.content,
            metadata: nextMetadata,
          };
        }
      }

      if (streamingAssistantMessage) {
        setStreamingAssistantSnapshot({
          message: streamingAssistantMessage,
          messageId: streamingAssistantMessage.id,
          messageIds: Array.from(streamingAssistantMessageIds),
          renderVersion: 0,
        });
      }

      const updateStreamingAssistantMessage = (
        updater: (message: ChatMessageItem) => ChatMessageItem,
      ) => {
        if (!streamingAssistantMessage) {
          return;
        }
        streamingAssistantMessage = updater(streamingAssistantMessage);
        setStreamingAssistantSnapshot((current) => {
          // reconcileCommittedArtifactOutputs (the room's mid-run repair path)
          // can write a committed artifact_output block straight into the
          // snapshot via this same setter, independently of this closure's
          // local `streamingAssistantMessage`. Without folding that back in
          // here, the very next stream event (this call, e.g. a text delta)
          // would blindly overwrite the snapshot with the block-less local
          // projection and silently revert that reconcile.
          const message =
            current?.message &&
            streamingAssistantMessageIds.has(current.message.id)
              ? mergeCommittedArtifactOutputsIntoMessage({
                  authoritative: current.message,
                  current: streamingAssistantMessage as ChatMessageItem,
                })
              : (streamingAssistantMessage as ChatMessageItem);
          streamingAssistantMessage = message;
          return {
            message,
            messageId: streamingAssistantMessageId,
            messageIds: Array.from(streamingAssistantMessageIds),
            renderVersion: (current?.renderVersion ?? 0) + 1,
          };
        });
      };

      const commitStreamingAssistantMessage = () => {
        // A queued snapshot updater can still hold the optimistic id after
        // the server has assigned one. Commit under the authoritative id so
        // the subsequent server page cannot create a second reply/version.
        const committedMessage = streamingAssistantMessage
          ? {
              ...streamingAssistantMessage,
              id: persistedAssistantMessageId ?? streamingAssistantMessage.id,
            }
          : null;
        if (!committedMessage) {
          setStreamingAssistantSnapshot(null);
          return;
        }
        streamingAssistantMessageIds.add(streamingAssistantMessageId);
        streamingAssistantMessageIds.add(committedMessage.id);
        setMessages((previous) => {
          let committedWithArtifactOutputs = committedMessage;
          for (const message of previous) {
            if (streamingAssistantMessageIds.has(message.id)) {
              committedWithArtifactOutputs =
                mergeCommittedArtifactOutputsIntoMessage({
                  authoritative: message,
                  current: committedWithArtifactOutputs,
                });
            }
          }
          let found = false;
          let inserted = false;
          const next: ChatMessageItem[] = [];
          for (const message of previous) {
            if (!streamingAssistantMessageIds.has(message.id)) {
              next.push(message);
              continue;
            }
            found = true;
            if (!inserted) {
              next.push(committedWithArtifactOutputs);
              inserted = true;
            }
          }
          return found ? next : [...next, committedWithArtifactOutputs];
        });
        setStreamingAssistantSnapshot(null);
      };

      const drainQueuedDeltasNow = () => {
        if (!streamRenderBuffer.hasQueuedDeltas()) {
          latestAssistantMessageContent =
            streamingAssistantMessage?.content ?? assistantText;
          return;
        }

        const nextDelta = streamRenderBuffer.drainQueuedDeltas();
        assistantText += nextDelta;
        streamRenderBuffer.appendText(nextDelta);
        latestAssistantMessageContent = assistantText;
        updateStreamingAssistantMessage((message) => ({
          ...message,
          content: assistantText,
          metadata: {
            ...message.metadata,
            renderBlocks: streamRenderBuffer.snapshotRenderBlocks(),
            threadRun: {
              ...(toObjectRecord(message.metadata.threadRun) ?? {}),
              idempotencyKey: durableRunKey,
              status: "running",
              mode: input.mode,
            },
          },
        }));
      };

      const markStreamingAssistantAsError = (errorInput: {
        agentRunStop?: unknown;
        agentRunProgress?: unknown;
        code?: string | null;
        error: string;
        messageId?: string | null;
        parentMessageId?: string | null;
        parentMessageIdProvided?: boolean;
        serverPersisted?: boolean;
        userMessageId?: string | null;
      }) => {
        drainQueuedDeltasNow();
        if (streamToolCallsById.size > 0) {
          for (const [toolId, toolCall] of streamToolCallsById.entries()) {
            if (
              toolCall.status === "running" ||
              toolCall.status === "approval_requested"
            ) {
              streamToolCallsById.set(toolId, {
                ...toolCall,
                status: "error",
                error:
                  toolCall.error ??
                  (errorInput.code === "CLIENT_CANCELLED"
                    ? TOOL_STOPPED_BY_USER_ERROR
                    : t("toolExecutionFailed")),
              });
            }
          }
        }
        if (streamThinkingStepsById.size > 0) {
          for (const [stepId, step] of streamThinkingStepsById.entries()) {
            if (step.status === "in_progress") {
              streamThinkingStepsById.set(stepId, {
                ...step,
                status: "completed",
              });
            }
          }
        }

        const previousAssistantMessageId = streamingAssistantMessageId;
        const messageId = errorInput.messageId || previousAssistantMessageId;
        streamingAssistantMessageIds.add(previousAssistantMessageId);
        streamingAssistantMessageIds.add(messageId);
        const userMessageId =
          errorInput.userMessageId ?? persistedUserMessageId;
        const isClientCancelled = errorInput.code === "CLIENT_CANCELLED";
        persistedAssistantMessageId = messageId;
        hasServerPersistedAssistantMessage =
          errorInput.serverPersisted === true;
        streamingAssistantMessageId = messageId;
        if (
          streamingAssistantMessage &&
          streamingAssistantMessage.id !== previousAssistantMessageId
        ) {
          streamingAssistantMessage = {
            ...streamingAssistantMessage,
            id: previousAssistantMessageId,
          };
        }
        updateStreamingAssistantMessage((message) => ({
          ...message,
          id: messageId,
          content: latestAssistantMessageContent,
          parentMessageId:
            errorInput.parentMessageIdProvided === true
              ? (errorInput.parentMessageId ?? null)
              : message.parentMessageId,
          metadata: {
            ...message.metadata,
            isError: !isClientCancelled,
            isCancelled: isClientCancelled,
            ...agentRunStopMetadata(errorInput.agentRunStop, isClientCancelled),
            ...agentRunProgressMetadata(
              errorInput.agentRunProgress,
              message.metadata.agentRunProgress,
              isClientCancelled,
            ),
            excludeFromContext: true,
            error: errorInput.error,
            errorCode: errorInput.code ?? null,
            userMessageId,
            sourceUserMessageId: userMessageId,
            [STREAM_TEXT_PAUSED_KEY]: false,
            [STREAM_TEXT_INTERRUPTED_KEY]: false,
            toolCalls: [...streamToolCallsById.values()].filter((toolCall) =>
              shouldRenderToolCall(toolCall, [
                ...streamThinkingStepsById.values(),
              ]),
            ),
            thinkingSteps: [...streamThinkingStepsById.values()],
            renderBlocks: streamRenderBuffer.snapshotRenderBlocks(),
            threadRun: {
              ...(toObjectRecord(message.metadata.threadRun) ?? {}),
              idempotencyKey: durableRunKey,
              status: isClientCancelled ? "cancelled" : "failed",
              mode: input.mode,
            },
          },
        }));
        commitStreamingAssistantMessage();
      };

      const markStreamErrorForRun: typeof markStreamingAssistantAsError = (
        errorInput,
      ) => {
        if (recoverableAttach && !streamError) {
          attachRecovery.preErrorMessage = streamingAssistantMessage;
        }
        markStreamingAssistantAsError(errorInput);
      };
      // The first non-error event of a recoverable attach means the connection
      // works again: the next failure streak gets a fresh retry budget.
      const noteAttachProgress = () => {
        if (!recoverableAttach || attachRecovery.progressNoted || streamError) {
          return;
        }
        attachRecovery.progressNoted = true;
        attachReattach.noteAttachProgress(durableRunKey);
      };
      const updateStreamingAssistantMessageForRun: typeof updateStreamingAssistantMessage =
        (updater) => {
          noteAttachProgress();
          updateStreamingAssistantMessage(updater);
        };

      try {
        const streamResult = await runChatStream({
          appendReasoningChunk,
          attachOnly: input.attachOnly,
          byokSelections: input.byokSelections,
          catalogKindEnabled,
          command: input.command,
          invocation: input.invocation,
          content: input.content,
          durableRunKey,
          getAssistantText: () => assistantText,
          getPersistedUserMessageId: () => persistedUserMessageId,
          getStreamingAssistantMessage: () => streamingAssistantMessage,
          getStreamingAssistantMessageId: () => streamingAssistantMessageId,
          images: input.images,
          webPages: input.webPages,
          onScreen: input.onScreen,
          assistantMessageId: input.assistantMessageId,
          isCompletedArtifactToolCall,
          isCompletedWorkfileWriteToolCall,
          markStreamingAssistantAsError: markStreamErrorForRun,
          mergeThinkingStepRecords,
          mode: input.mode,
          mentionedSourceIds: input.mentionedSourceIds,
          normalizeCitationRecords,
          normalizeModelReasoningSegmentRecord,
          normalizeThinkingStepRecord,
          normalizeThreadCommandRequest,
          onCreatedUserMessageId: (messageId) => {
            if (createdUserMessageId === tempUserId) {
              createdUserMessageId = messageId;
            }
          },
          onToolConfirmationRequested: ({
            assistantMessageId,
            liveConfirmations,
          }) => {
            onToolConfirmationRequested?.({
              assistantMessageId:
                assistantMessageId ??
                persistedAssistantMessageId ??
                streamingAssistantMessageId ??
                null,
              liveConfirmations,
              mode: input.mode,
              runKey: durableRunKey,
              threadRunId: preparedThreadRunId,
            });
          },
          onPersistedAssistantMessageId: (messageId) => {
            noteAttachProgress();
            persistedAssistantMessageId = messageId;
            updateActiveRunIfCurrent(durableRunKey, (run) => ({
              ...run,
              assistantMessageId: messageId,
            }));
          },
          onPersistedUserMessageId: (messageId) => {
            input.onAccepted?.();
            persistedUserMessageId = messageId;
            updateActiveRunIfCurrent(durableRunKey, (run) => ({
              ...run,
              userMessageId: messageId,
            }));
          },
          onPreparedEffectiveSourceIds: (sourceIds) => {
            preparedEffectiveSourceIds = sourceIds;
          },
          onPreparedThreadRun: (threadRun) => {
            noteAttachProgress();
            input.onAccepted?.();
            preparedThreadRunId = toNullableString(threadRun.id);
            updateActiveRunIfCurrent(durableRunKey, (run) => ({
              ...run,
              id: toNullableString(threadRun.id) ?? run.id,
              assistantMessageId:
                toNullableString(threadRun.assistantMessageId) ??
                run.assistantMessageId,
              mode:
                threadRun.mode === "send" ||
                threadRun.mode === "refresh" ||
                threadRun.mode === "edit" ||
                threadRun.mode === "resume"
                  ? threadRun.mode
                  : run.mode,
              approvalRequestedAt:
                toNullableString(threadRun.approvalRequestedAt) ??
                run.approvalRequestedAt,
              approvalExpiresAt:
                toNullableString(threadRun.approvalExpiresAt) ??
                run.approvalExpiresAt,
            }));
          },
          onStreamError: (error) => {
            streamError = error;
          },
          onSuppressErrorToast: (nextSuppressErrorToast) => {
            suppressErrorToast = nextSuppressErrorToast;
          },
          refreshedArtifactToolIds,
          refreshedWorkfileToolIds,
          resolveToolCallFromStreamEvent,
          searchEnabled: input.searchEnabled ?? searchEnabled,
          selectedByokModels,
          selectedModels,
          setArtifactsRefreshKey,
          setAssistantText: (text) => {
            assistantText = text;
          },
          setHasRenderedDelta: () => {},
          setLatestAssistantMessageContent: (content) => {
            latestAssistantMessageContent = content;
          },
          setMessages,
          setStreamingAssistantMessage: (message) => {
            streamingAssistantMessage = message;
          },
          setStreamingAssistantMessageId: (messageId) => {
            streamingAssistantMessageId = messageId;
          },
          setWorkfilesRefreshKey,
          shouldRenderToolCall,
          skillIds: input.skillIds,
          sourceIds: input.sourceIds,
          sourceSelectionRevision: input.sourceSelectionRevision,
          streamRenderBuffer,
          streamThinkingStepsById,
          streamToolCallsById,
          streamWithSelectedLlm,
          streamingAssistantMessageIds,
          tempUserId,
          thinking: input.thinking,
          toolApprovalResume: input.toolApprovalResume,
          thinkingSettings,
          threadId,
          throwStreamRequestError,
          timezone: resolveClientTimezone(),
          toNullableString,
          toObjectRecord,
          tools: input.tools,
          updateChatTitle,
          updateStreamingAssistantMessage:
            updateStreamingAssistantMessageForRun,
          userMessageId: input.userMessageId,
          workspaceId,
        });
        receivedFinishEvent = streamResult.receivedFinishEvent;
        // A proactive `askUser` question parks the run on the same
        // `waiting_for_approval` status as a tool confirmation; both surface in
        // the intervention bar and resume via the same replay route.
        waitingForApproval = isUserPausedFinishReason(
          streamResult.finishReason,
        );

        commitStreamingAssistantMessage();

        if (streamError) {
          throw streamError;
        }
        if (!receivedFinishEvent) {
          if (recoverableAttach) {
            // A clean end-of-stream before the run finished: the run may still
            // be executing. Release the attach slot and reconcile, rather than
            // holding it (which would keep the UI executing after the run ends).
            attachFailed = true;
            attachReattach.handleAttachFailure(
              durableRunKey,
              new Error("The live stream ended before the run finished."),
            );
            return;
          }
          detachedWithoutFinish = true;
          return;
        }
        if (input.attachOnly) {
          attachReattach.noteAttachSucceeded(durableRunKey);
        }

        if (waitingForApproval) {
          // Eagerly transition the local run status so the confirmation bar
          // renders immediately, before the network call to getActiveThreadRun.
          updateActiveRunIfCurrent(durableRunKey, (run) => ({
            ...run,
            assistantMessageId:
              persistedAssistantMessageId ??
              streamingAssistantMessageId ??
              run.assistantMessageId,
            status: "waiting_for_approval",
          }));
          const activeRunResult = await contentClient
            .getActiveThreadRun(workspaceId, threadId)
            .catch(() => null);
          const activeRun =
            activeRunResult?.threadRun?.idempotencyKey === durableRunKey
              ? normalizeActiveThreadRun(activeRunResult.threadRun)
              : null;
          if (activeRun) {
            updateActiveRunIfCurrent(durableRunKey, (run) => ({
              ...run,
              ...activeRun,
              assistantMessageId:
                activeRun.assistantMessageId ?? run.assistantMessageId,
              status: "waiting_for_approval",
            }));
          }
          clearAttachedRunKeyIfCurrent(durableRunKey);
          return;
        }

        const usedSourceIds = new Set(input.sourceIds ?? []);
        messages.forEach((message) => {
          const messageSourceIds =
            resolveMessageEffectiveSourceIds(message) ??
            expandSelectedSources(
              librarySources,
              resolveMessageSourceIds(message),
            ).map((source) => source.id);
          messageSourceIds.forEach((sourceId) => {
            usedSourceIds.add(sourceId);
          });
        });
        const currentEffectiveSourceIds =
          preparedEffectiveSourceIds ??
          expandSelectedSources(librarySources, input.sourceIds ?? []).map(
            (source) => source.id,
          );
        currentEffectiveSourceIds.forEach((sourceId) => {
          usedSourceIds.add(sourceId);
        });
        updateChatSourceCount(threadId, usedSourceIds.size);

        setWorkfilesRefreshKey((value) => value + 1);
        if (refreshedArtifactToolIds.size > 0) {
          setArtifactsRefreshKey((value) => value + 1);
        }
        clearRunIfCurrent(durableRunKey);
        clearAttachedRunKeyIfCurrent(durableRunKey);
      } catch (error) {
        const errorMessage = getDisplayErrorMessage(error);
        reportLocalAvailabilityError(
          `/v1/workspaces/${encodeURIComponent(workspaceId)}/threads/${encodeURIComponent(threadId)}/stream`,
          error,
        );
        // A reload attach that failed in transport says nothing about the
        // run, which keeps executing server-side: a network/5xx failure, or a
        // server `error` event with no finish (the attach itself broke; a real
        // run error always comes with a finish). Undo any error mark, keep the
        // partial render and the active run (Stop stays), and let recovery
        // reconcile/re-attach. A 4xx or a finished error keeps the old path.
        const isAttachTransportFailure =
          recoverableAttach &&
          (streamError
            ? !receivedFinishEvent
            : isTransientStreamRequestFailure(error));
        if (isAttachTransportFailure) {
          attachFailed = true;
          if (attachRecovery.preErrorMessage) {
            streamingAssistantMessage = attachRecovery.preErrorMessage;
          }
          commitStreamingAssistantMessage();
          attachReattach.handleAttachFailure(durableRunKey, error);
          return;
        }
        // The server's one-run-per-thread backstop: this queued send lost the
        // race for the free window. Don't restore the composer or toast — the
        // controller re-queues it (see onRunAlreadyActive) so it isn't lost.
        const isRunAlreadyActive = isRunAlreadyActiveStreamError(error);
        const hadServerPersistedAssistantMessage =
          hasServerPersistedAssistantMessage;
        const existingPersistedAssistantMessageId = persistedAssistantMessageId;
        const hasServerUserMessage =
          persistedUserMessageId !== null &&
          !persistedUserMessageId.startsWith("temp-user-");

        if (
          !existingPersistedAssistantMessageId &&
          (hasServerUserMessage || input.attachOnly)
        ) {
          markStreamingAssistantAsError({
            error: errorMessage,
            userMessageId: persistedUserMessageId,
          });
        }

        if (!existingPersistedAssistantMessageId) {
          if (hasServerUserMessage) {
            window.setTimeout(() => {
              void loadThreadMessages();
            }, 750);
          } else {
            setMessages((previous) => {
              const withoutFailedTemporaryMessages = previous.filter(
                (message) =>
                  !streamingAssistantMessageIds.has(message.id) &&
                  message.id !== streamingAssistantMessage?.id &&
                  (!createdUserMessageId ||
                    message.id !== createdUserMessageId),
              );
              return withoutFailedTemporaryMessages;
            });
            setStreamingAssistantSnapshot(null);
            if (
              (!isRunAlreadyActive || !input.onRunAlreadyActive) &&
              !input.attachOnly &&
              input.mode === "send"
            ) {
              restoreWebPages(input);
            }
            if (
              // Only a queued replay (onRunAlreadyActive set) suppresses the
              // restore — the controller re-queues it. A normal send that raced
              // into a 409 must restore the composer, or the message is lost.
              (!isRunAlreadyActive || !input.onRunAlreadyActive) &&
              !input.attachOnly &&
              input.mode === "send" &&
              typeof input.content === "string"
            ) {
              setComposerInitialInput(input.content);
              setComposerResetKey((value) => value + 1);
            }
          }
        } else if (hadServerPersistedAssistantMessage) {
          window.setTimeout(() => {
            void loadThreadMessages();
          }, 0);
        }

        input.onFailed?.(error);
        if (isRunAlreadyActive && input.onRunAlreadyActive) {
          input.onRunAlreadyActive();
        } else if (!suppressErrorToast) {
          toast.error(
            sanitizeClientErrorMessage(errorMessage, tErrors) ?? errorMessage,
          );
        }
      } finally {
        markRunTerminal({
          attachFailed,
          detachedWithoutFinish,
          durableRunKey,
          waitingForApproval,
        });
      }
    },
    [
      t,
      tErrors,
      attachReattach,
      catalogKindEnabled,
      clearAttachedRunKeyIfCurrent,
      clearEditingState,
      clearRunIfCurrent,
      currentUserId,
      librarySources,
      loadThreadMessages,
      markRunStarted,
      markRunTerminal,
      messages,
      onToolConfirmationRequested,
      searchEnabled,
      selectedByokModels,
      selectedModels,
      setArtifactsRefreshKey,
      setComposerInitialInput,
      setComposerResetKey,
      setMessages,
      setStreamingAssistantSnapshot,
      setWorkfilesRefreshKey,
      streamWithSelectedLlm,
      supersedeInFlightThreadMessageLoads,
      threadId,
      thinkingSettings,
      updateChatSourceCount,
      updateChatTitle,
      updateActiveRunIfCurrent,
      workspaceId,
      localStatus.ready,
      localStatus.message,
    ],
  );

  return { streamThreadAction };
}
