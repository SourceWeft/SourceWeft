import { useTranslations } from "next-intl";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
} from "@sourceweft/ui-web/components/ai-elements/conversation";
import type { PromptInputMentionSourceLoader } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import type { FileUIPart } from "ai";
import { usePageReadKinds } from "../../../../../lib/on-screen";
import { useChatHubContext } from "../chat-hub-context";
import type { SourceItem } from "../source-types";
import { Composer } from "./composer";
import { saveWebPageAsSource, waitingWebPages } from "./composer-web-pages";
import type {
  ChatSendInput,
  ChatSkillItem,
  ChatToolName,
  CapabilityCatalog,
  PromptThinkingCapabilities,
  PromptThinkingSettings,
} from "./types";
import type { ComposerOptionsState } from "./composer-options";
import { EmptyStateIntro } from "./empty-state-intro";
import { StarterSuggestions } from "./starter-suggestions";

function promptFilesToImages(files: FileUIPart[] | undefined) {
  return (files ?? [])
    .filter(
      (file) =>
        file.type === "file" &&
        file.mediaType?.startsWith("image/") &&
        typeof file.url === "string" &&
        file.url.startsWith("data:"),
    )
    .map((file) => ({
      dataUrl: file.url,
      fileName: file.filename,
      mimeType: file.mediaType as
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" | undefined,
    }));
}

export function EmptyState({
  composerDraftKey,
  workspaceId,
  webPagesKey,
  workingFolderSlot,
  onSendMessage,
  composerInitialInput,
  composerResetKey,
  allSources,
  sourceMentionLoader,
  selectedSources,
  availableSkills,
  capabilityCatalog,
  selectedSkillIds,
  selectedMcpInstallIds,
  selectedMcpToolIds,
  onRemoveSource,
  onSkillSelectionChange,
  submitDisabled = false,
  searchEnabled,
  onSearchEnabledChange,
  thinkingCapabilities,
  thinkingSettings,
  onThinkingSettingsChange,
  modelCapabilities,
  imageModelAvailable,
  imageModelAlias,
  notionConnectorId = null,
  activeConnectorIds,
  disabledToolNames = [],
  onDisabledToolNamesChange,
  onStopStreaming,
  isStopping = false,
  composerOptions,
  onComposerOptionsChange,
}: {
  composerDraftKey?: string;
  workspaceId?: string | null;
  webPagesKey?: string;
  workingFolderSlot?: import("react").ReactNode;
  onSendMessage: (input: ChatSendInput) => void;
  composerInitialInput?: string;
  composerResetKey?: number;
  allSources: SourceItem[];
  sourceMentionLoader?: PromptInputMentionSourceLoader;
  selectedSources: SourceItem[];
  availableSkills?: ChatSkillItem[];
  capabilityCatalog?: CapabilityCatalog | null;
  selectedSkillIds?: string[];
  selectedMcpInstallIds?: string[];
  selectedMcpToolIds?: string[];
  onRemoveSource: (id: string) => void;
  onSkillSelectionChange?: (skillIds: string[]) => void;
  submitDisabled?: boolean;
  searchEnabled?: boolean;
  onSearchEnabledChange?: (enabled: boolean) => void;
  thinkingCapabilities?: PromptThinkingCapabilities;
  thinkingSettings?: PromptThinkingSettings;
  onThinkingSettingsChange?: (settings: PromptThinkingSettings) => void;
  modelCapabilities?: Record<string, unknown>;
  imageModelAvailable?: boolean;
  imageModelAlias?: string | null;
  notionConnectorId?: string | null;
  activeConnectorIds?: Record<string, string | null>;
  disabledToolNames?: ChatToolName[];
  onDisabledToolNamesChange?: (toolNames: ChatToolName[]) => void;
  onStopStreaming?: () => void;
  isStopping?: boolean;
  composerOptions?: ComposerOptionsState;
  onComposerOptionsChange?: (options: ComposerOptionsState) => void;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const hub = useChatHubContext();
  const canRead = usePageReadKinds();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <Conversation className="h-full min-h-0 flex-1 overflow-hidden">
        <ConversationContent className="flex min-h-full items-center justify-center px-4 py-6 sm:px-6">
          <div className="mx-auto flex w-full max-w-4xl flex-col items-start justify-center gap-8">
            <ConversationEmptyState className="w-full items-start gap-4 p-0 text-left">
              <div className="space-y-2">
                <EmptyStateIntro />
              </div>
              <StarterSuggestions
                addSourceDisabled={!workspaceId || !hub}
                canRead={canRead}
                hasSelectedSources={selectedSources.length > 0}
                onAddSource={() => hub?.openAddSource()}
                onSelect={(content) => onSendMessage({ content })}
              />
            </ConversationEmptyState>
          </div>
        </ConversationContent>
      </Conversation>

      <div className="shrink-0 border-t border-border/60 bg-background/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
          <Composer
            draftKey={composerDraftKey}
            dictationWorkspaceId={workspaceId}
            webPagesKey={webPagesKey}
            onSaveWebPage={saveWebPageAsSource}
            workingFolderSlot={workingFolderSlot}
            className="w-full"
            allSources={allSources}
            sourceMentionLoader={sourceMentionLoader}
            submitDisabled={submitDisabled}
            isStopping={isStopping}
            initialInput={composerInitialInput}
            inputKey={composerResetKey}
            onRemoveSource={onRemoveSource}
            onSkillSelectionChange={onSkillSelectionChange}
            onSubmit={(
              message,
              tools,
              command,
              skillIds,
              content,
              invocation,
            ) =>
              onSendMessage({
                content: content ?? message.text.trim(),
                images: promptFilesToImages(message.files),
                ...waitingWebPages(webPagesKey),
                mentionedSourceIds: message.mentionedSourceIds,
                skillIds,
                tools,
                command,
                invocation,
              })
            }
            onStopStreaming={onStopStreaming}
            onSearchEnabledChange={onSearchEnabledChange}
            onThinkingSettingsChange={onThinkingSettingsChange}
            placeholder={t("composer.placeholder")}
            searchEnabled={searchEnabled}
            availableSkills={availableSkills}
            capabilityCatalog={capabilityCatalog}
            selectedSkillIds={selectedSkillIds}
            selectedMcpInstallIds={selectedMcpInstallIds}
            selectedMcpToolIds={selectedMcpToolIds}
            selectedSources={selectedSources}
            thinkingCapabilities={thinkingCapabilities}
            thinkingSettings={thinkingSettings}
            modelCapabilities={modelCapabilities}
            imageModelAvailable={imageModelAvailable}
            imageModelAlias={imageModelAlias}
            notionConnectorId={notionConnectorId}
            activeConnectorIds={activeConnectorIds}
            disabledToolNames={disabledToolNames}
            onDisabledToolNamesChange={onDisabledToolNamesChange}
            composerOptions={composerOptions}
            onComposerOptionsChange={onComposerOptionsChange}
          />
        </div>
      </div>
    </section>
  );
}
