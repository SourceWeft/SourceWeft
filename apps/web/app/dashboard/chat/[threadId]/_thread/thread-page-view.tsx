"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import {
  LocalOperationContext,
  LocalConversationNotice,
  useLocalConversationStatus,
} from "../../_components/local-conversation-status";
import { minimalSourceItem } from "../../_components/source-types";
import { ChatCanvas } from "../../_components/chat-canvas";
import { ChatErrorNotice } from "../../_components/chat-canvas/chat-error-notice";
import { selectedModelCapabilities } from "../../_components/model-catalog-utils";
import { ChatCanvasPanelSkeleton } from "../../../../_components/route-loading-skeleton";
import type { ChatUiState } from "../../_components/chat-ui-state";
import { ThreadDialogs } from "./thread-dialogs";
import { ScheduledRunNotice } from "./scheduled-run-notice";
import { AssistantThreadNotice } from "./assistant-thread-notice";
import { ThreadHeader } from "./thread-header";
import { ThreadPresenceAvatars } from "./thread-presence-avatars";
import { ThreadTypingIndicator } from "./thread-typing-indicator";
import { ThreadSidePanels } from "./thread-side-panels";
import type { useThreadPageController } from "./use-thread-page-controller";
import {
  useChatHubContext,
  useRegisterChatHub,
  type ChatHubRegistration,
} from "../../_components/chat-hub-context";
import { webPagesKey } from "../../../../../lib/pending-web-pages";

function ModelCatalogErrorState() {
  const t = useTranslations("dashboardChat");
  return (
    <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-background px-6 py-10">
      <div className="max-w-sm text-center">
        <h2 className="text-sm font-semibold text-foreground">
          {t("modelCatalog.failedTitle")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("modelCatalog.failedRefresh")}
        </p>
      </div>
    </section>
  );
}

function ThreadUnavailableState() {
  const t = useTranslations("dashboardChat");
  return (
    <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-background px-6 py-10">
      <div className="max-w-sm text-center">
        <h2 className="text-sm font-semibold text-foreground">
          {t("thread.unavailableTitle")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("thread.unavailableBody")}
        </p>
      </div>
    </section>
  );
}

function shouldRenderThreadSkeleton(chatUiState: ChatUiState) {
  return (
    chatUiState.skeletonPolicy === "canvas" ||
    chatUiState.skeletonPolicy === "overlay"
  );
}

export function DashboardChatThreadPageView({
  activeAssistantVersion,
  assistantVersionById,
  activeThreadRun,
  activeRunLookupPending,
  otherUserRunActive,
  presentViewers,
  typingViewers,
  onComposerType,
  queuedSends,
  onCancelQueuedSend,
  chatExecutionState,
  chatUiState,
  activeConnectorTools,
  activeCitationIndex,
  activeMcpInstallIds,
  activeMcpToolIds,
  activeSkillIds,
  activeSourceIds,
  activeVersionByGroup,
  artifactStatuses,
  artifactsRefreshKey,
  availableModels,
  availableSkills,
  hubSkills,
  capabilityCatalog,
  byokCredentials,
  byokModelConfig,
  byokModels,
  byokProviders,
  cancelEditing,
  composerInitialCommand,
  composerInitialInput,
  firstTurn,
  composerResetKey,
  composerOptions,
  disabledToolNames,
  displayedCitations,
  editingGroupId,
  editingMessageId,
  handleActiveVersionChange,
  handleArtifactPreview,
  handleCitationClick,
  handleComposerOptionsChange,
  handleConnectorsChange,
  handleLibrarySourcesLoad,
  handleLibrarySourcesMerge,
  handleMcpSelectionChange,
  handleModelSelect,
  handleRefreshLatest,
  handleEndQuestions,
  handleUploadCurrentPage,
  handleResumeToolConfirmation,
  handleRestartFromMessage,
  handleSendMessage,
  handleSourceHubCitationOpen,
  handleSourcePreview,
  handleThreadByokSelect,
  handleStopStreaming,
  handleThinkingSettingsChange,
  handleWorkfilePreview,
  hasCachedWorkspaceSources,
  highlightedMessageId,
  initialSourcesForWorkspace,
  isDesktopPanel,
  isLoadingOlderMessages,
  isPersistentLayout,
  isStopping,
  isStreaming,
  librarySources,
  loadAvailableSkills,
  loadOlderThreadMessages,
  loadThreadMessages,
  latestRunFailure,
  loadSourceMentions,
  messageGroups,
  olderMessagesCursor,
  threadUsedBrowser,
  persistActiveSourceIds,
  previewArtifact,
  previewCitation,
  previewSource,
  previewWorkfile,
  searchEnabled,
  selectedByokModels,
  selectedModels,
  selectedSources,
  handleSkillSelectionChange,
  setByokCredentials,
  setByokModelConfig,
  setByokModels,
  setByokProviders,
  setDisabledToolNames,
  setPreviewArtifact,
  setPreviewCitation,
  setPreviewSource,
  setPreviewWorkfile,
  setSearchEnabled,
  setSelectedModels,
  setShortcutsOpen,
  shortcutDefinitions,
  shortcutsOpen,
  scrollToMessage,
  sourcesVisible,
  threadCitations,
  threadId,
  threadTitle,
  isScheduledRun,
  hostOwnedOrigin,
  parentThread,
  threadMemory,
  threadBrowser,
  openParentThread,
  openThreadInNewWindow,
  embedMode,
  subagentPanel,
  subagentChildren,
  openSubagent,
  thinkingSettings,
  toolConfirmationInterventionSignal,
  toggleSourcesVisible,
  workfilesRefreshKey,
  workspaceId,
  workspaceName,
  localQueuePaused,
  resumeLocalQueue,
}: ReturnType<typeof useThreadPageController>) {
  const t = useTranslations("dashboardChat");
  const chatHubContext = useChatHubContext();
  const localStatus = useLocalConversationStatus(workspaceId, threadId);
  const chatHubRegistration = useMemo<ChatHubRegistration>(
    () => ({
      activeCitationIndex,
      activeCitationMessageId: activeAssistantVersion?.id ?? null,
      activeMcpInstallIds,
      activeMcpToolIds,
      activeSkillIds,
      activeSourceIds,
      artifactsRefreshKey,
      availableSkills,
      hubSkills,
      capabilityCatalog,
      disabledToolNames,
      displayedCitations,
      initialSources: initialSourcesForWorkspace,
      initialSourcesLoaded: hasCachedWorkspaceSources(workspaceId),
      mode: "thread",
      onArtifactOpen: setPreviewArtifact,
      onArtifactPreviewClose: () => setPreviewArtifact(null),
      onCitationLocate: scrollToMessage,
      onCitationOpen: handleSourceHubCitationOpen,
      onConnectorsChange: handleConnectorsChange,
      onMcpSelectionChange: handleMcpSelectionChange,
      onSelectionChange: persistActiveSourceIds,
      onSkillSelectionChange: handleSkillSelectionChange,
      onSkillsCatalogChange: loadAvailableSkills,
      onSourceLoad: handleLibrarySourcesLoad,
      onSourceMerge: handleLibrarySourcesMerge,
      previewArtifact,
      subagentPanel,
      threadCitations,
      threadId,
      threadTitle,
      workfilesRefreshKey,
      workspaceId,
      workspaceName,
    }),
    [
      activeAssistantVersion?.id,
      activeCitationIndex,
      activeMcpInstallIds,
      activeMcpToolIds,
      activeSkillIds,
      activeSourceIds,
      artifactsRefreshKey,
      availableSkills,
      hubSkills,
      capabilityCatalog,
      disabledToolNames,
      displayedCitations,
      handleConnectorsChange,
      handleLibrarySourcesLoad,
      handleLibrarySourcesMerge,
      handleMcpSelectionChange,
      handleSourceHubCitationOpen,
      hasCachedWorkspaceSources,
      initialSourcesForWorkspace,
      loadAvailableSkills,
      persistActiveSourceIds,
      previewArtifact,
      scrollToMessage,
      handleSkillSelectionChange,
      setPreviewArtifact,
      subagentPanel,
      threadCitations,
      threadId,
      threadTitle,
      workfilesRefreshKey,
      workspaceId,
      workspaceName,
    ],
  );
  useRegisterChatHub(chatHubRegistration);

  return (
    <LocalOperationContext.Provider
      value={{
        blocked: !localStatus.ready,
        message: localStatus.message,
        isLocalThread: localStatus.info?.executionTarget.kind === "local",
        threadId,
      }}
    >
      <div className="flex h-full min-h-0 w-full overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <ThreadHeader
            workspaceId={workspaceId}
            threadId={threadId}
            activeSubagentId={subagentPanel?.threadId ?? null}
            embedMode={embedMode}
            onOpenInNewWindow={openThreadInNewWindow}
            onOpenParentThread={openParentThread}
            onOpenSubagent={openSubagent}
            parentThread={parentThread}
            threadMemory={threadMemory}
            threadBrowser={threadBrowser}
            subagentChildren={subagentChildren}
            availableModels={availableModels}
            byokCredentials={byokCredentials}
            byokModels={byokModels}
            byokProviders={byokProviders}
            byokSelections={selectedByokModels}
            isModelCatalogLoading={chatUiState.status === "model-loading"}
            isPersistentLayout={isPersistentLayout}
            onAddByokModel={setByokModelConfig}
            onByokSelect={handleThreadByokSelect}
            onModelSelect={handleModelSelect}
            onOpenHub={() => {
              chatHubContext?.setMobileHubOpen(true);
            }}
            onToggleSources={toggleSourcesVisible}
            presenceSlot={<ThreadPresenceAvatars viewers={presentViewers} />}
            selectedModels={selectedModels}
            setSelectedModels={setSelectedModels}
            sourcesVisible={sourcesVisible}
            threadTitle={threadTitle}
          />

          <LocalConversationNotice status={localStatus} />
          {isScheduledRun ? (
            <ScheduledRunNotice workspaceId={workspaceId} threadId={threadId} />
          ) : null}
          {firstTurn.recovery && (
            <div role="alert" className="shrink-0 border-b px-4 py-3 text-sm">
              <p>{firstTurn.recovery.message}</p>
              <p className="max-h-32 overflow-auto whitespace-pre-wrap">
                {firstTurn.recovery.turn.content}
              </p>
              {!!firstTurn.recovery.turn.images?.length && (
                <p>
                  {t("thread.imagesSaved", {
                    count: firstTurn.recovery.turn.images.length,
                  })}
                </p>
              )}
              {!!firstTurn.recovery.turn.webPages?.length && (
                <p>
                  {t("thread.webPagesSaved", {
                    count: firstTurn.recovery.turn.webPages.length,
                  })}
                </p>
              )}
              <button
                type="button"
                className="mt-2 underline"
                disabled={!localStatus.ready}
                onClick={() => void firstTurn.retry()}
              >
                {t("thread.retryFirstMessage")}
              </button>
            </div>
          )}
          {localQueuePaused && localStatus.ready && queuedSends.length > 0 && (
            <div className="border-b px-4 py-2 text-sm" role="status">
              {t("thread.queuePaused")}
              <button
                type="button"
                className="ml-3 underline"
                onClick={resumeLocalQueue}
              >
                {t("thread.resumeQueued")}
              </button>
            </div>
          )}
          {latestRunFailure && !activeThreadRun && !isStreaming && (
            <div className="shrink-0 px-4 pt-3">
              <ChatErrorNotice
                title={t("thread.messageNotStarted")}
                message={latestRunFailure.errorMessage}
                code={latestRunFailure.errorCode}
              />
            </div>
          )}

          {chatUiState.status === "model-error" ? (
            <ModelCatalogErrorState />
          ) : chatUiState.status === "empty" &&
            chatUiState.errorKind === "thread" ? (
            <ThreadUnavailableState />
          ) : shouldRenderThreadSkeleton(chatUiState) ? (
            <ChatCanvasPanelSkeleton variant="thread" />
          ) : (
            <ChatCanvas
              messageRecoveryKey={threadId}
              webPagesKey={
                workspaceId ? webPagesKey({ threadId, workspaceId }) : undefined
              }
              activeVersionByGroup={activeVersionByGroup}
              assistantVersionById={assistantVersionById}
              activeThreadRun={activeThreadRun}
              activeRunLookupPending={activeRunLookupPending}
              otherUserRunActive={otherUserRunActive}
              typingIndicator={<ThreadTypingIndicator typing={typingViewers} />}
              composerNotice={
                hostOwnedOrigin ? (
                  <AssistantThreadNotice origin={hostOwnedOrigin} />
                ) : undefined
              }
              onComposerType={onComposerType}
              queuedSends={queuedSends}
              onCancelQueuedSend={onCancelQueuedSend}
              chatExecutionState={chatExecutionState}
              allSources={librarySources}
              availableSkills={availableSkills}
              capabilityCatalog={capabilityCatalog}
              composerInitialCommand={composerInitialCommand}
              composerInitialInput={composerInitialInput}
              composerResetKey={composerResetKey}
              composerOptions={composerOptions}
              editingMessageId={editingMessageId}
              highlightedMessageId={highlightedMessageId}
              hasOlderMessages={Boolean(olderMessagesCursor)}
              threadUsedBrowser={threadUsedBrowser}
              isEditing={Boolean(editingMessageId && editingGroupId)}
              isLoadingOlderMessages={isLoadingOlderMessages}
              isStreaming={isStreaming}
              isStopping={isStopping}
              messageGroups={messageGroups}
              mode="thread"
              onActiveVersionChange={handleActiveVersionChange}
              artifactStatuses={artifactStatuses}
              onArtifactPreview={handleArtifactPreview}
              onCancelEditing={cancelEditing}
              onComposerOptionsChange={handleComposerOptionsChange}
              onCitationClick={handleCitationClick}
              onSourcePreview={handleSourcePreview}
              onWorkfileClick={handleWorkfilePreview}
              onRemoveSource={(id) =>
                persistActiveSourceIds(activeSourceIds.filter((x) => x !== id))
              }
              onRefreshLatest={handleRefreshLatest}
              onEndQuestions={handleEndQuestions}
              onUploadCurrentPage={handleUploadCurrentPage}
              onResumeToolConfirmation={handleResumeToolConfirmation}
              onRestartFromMessage={handleRestartFromMessage}
              onSendMessage={handleSendMessage}
              onSkillSelectionChange={handleSkillSelectionChange}
              onStopStreaming={handleStopStreaming}
              searchEnabled={searchEnabled}
              onSearchEnabledChange={setSearchEnabled}
              sourceMentionLoader={loadSourceMentions}
              selectedSources={selectedSources}
              selectedSkillIds={activeSkillIds}
              selectedMcpInstallIds={activeMcpInstallIds}
              selectedMcpToolIds={activeMcpToolIds}
              onMcpSelectionChange={handleMcpSelectionChange}
              sourcesVisible={sourcesVisible}
              thinkingCapabilities={selectedModels.llm?.capabilities}
              toolConfirmationInterventionSignal={
                toolConfirmationInterventionSignal
              }
              modelCapabilities={selectedModelCapabilities(selectedModels)}
              imageModelAvailable={Boolean(selectedModels.image)}
              imageModelAlias={selectedModels.image?.modelAlias ?? null}
              notionConnectorId={activeConnectorTools.notionConnectorId}
              activeConnectorIds={activeConnectorTools.activeConnectorIds}
              disabledToolNames={disabledToolNames}
              onDisabledToolNamesChange={setDisabledToolNames}
              onLoadOlderMessages={() => void loadOlderThreadMessages()}
              onReloadMessages={loadThreadMessages}
              thinkingSettings={thinkingSettings}
              onThinkingSettingsChange={handleThinkingSettingsChange}
              threadTitle={threadTitle}
              workspaceId={workspaceId}
            />
          )}
        </div>

        <ThreadSidePanels
          isDesktopPanel={isDesktopPanel}
          isPersistentLayout={isPersistentLayout}
          subagentPanel={subagentPanel}
          onArtifactPreviewClose={() => setPreviewArtifact(null)}
          previewArtifact={previewArtifact}
          sourcesVisible={sourcesVisible}
          workspaceId={workspaceId}
        />

        <ThreadDialogs
          byokCredentials={byokCredentials}
          byokModelConfig={byokModelConfig}
          byokProviders={byokProviders}
          onByokConfigured={({ model, selection, type }) => {
            if (!model || !selection) {
              return;
            }
            handleThreadByokSelect({ model, selection, type });
          }}
          onByokModelConfigOpenChange={(open) => {
            if (!open) {
              setByokModelConfig(null);
            }
          }}
          onByokStateChange={({ credentials, models, providers }) => {
            setByokCredentials(credentials);
            setByokModels(models);
            setByokProviders(providers);
          }}
          onOpenSource={(target) => {
            setPreviewCitation(null);
            setPreviewSource(minimalSourceItem(target));
          }}
          onPreviewSourceOpenChange={(open) => {
            if (!open) {
              setPreviewCitation(null);
              setPreviewSource(null);
            }
          }}
          onPreviewWorkfileOpenChange={(open) => {
            if (!open) {
              setPreviewWorkfile(null);
            }
          }}
          onShortcutsOpenChange={setShortcutsOpen}
          previewCitation={previewCitation}
          previewSource={previewSource}
          previewWorkfile={previewWorkfile}
          shortcutDefinitions={shortcutDefinitions}
          shortcutsOpen={shortcutsOpen}
          workspaceId={workspaceId}
        />
      </div>
    </LocalOperationContext.Provider>
  );
}
