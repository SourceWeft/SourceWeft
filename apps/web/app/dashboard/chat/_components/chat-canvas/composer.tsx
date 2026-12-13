import type { McpUnavailableServer } from "@sourceweft/contracts";
import type { AgentContinuationInputBuilder } from "./agent-run-continuation";
import {
  readChatDraft,
  registerChatDraftFlusher,
  writeChatDraft,
  type ChatDraft,
} from "../../../../../lib/chat-drafts";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
} from "react";
import type { FileUIPart } from "ai";
import {
  ArrowUp,
  Brain,
  Globe,
  Image as ImageIcon,
  RotateCcw,
  SlidersHorizontal,
  X,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import {
  type PendingWebPage,
  usePendingWebPages,
} from "../../../../../lib/pending-web-pages";
import { useTranslations } from "next-intl";
import {
  Attachment,
  AttachmentHoverCard,
  AttachmentHoverCardContent,
  AttachmentHoverCardTrigger,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
  getAttachmentLabel,
} from "@sourceweft/ui-web/components/ai-elements/attachments";
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputMentionEditor,
  PromptInputProvider,
  PromptCommandIcon,
  PromptInputSubmit,
  PromptInputTools,
  usePromptInputAttachments,
  usePromptInputController,
  type PromptInputMentionSourceLoader,
  type PromptInputMessage,
  type PromptInputSegment,
  type PromptInputSlashCommand,
} from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import { ComposerScheduleButton } from "../../../scheduled/_components/composer-schedule-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sourceweft/ui-web/components/ui/select";
import { Switch } from "@sourceweft/ui-web/components/ui/switch";
import {
  AGENT_TOOL_NAMES,
  getAgentToolSlashCommand,
  hasAgentToolCapability,
  isAgentToolEnabledByDefault,
} from "@sourceweft/agent-tool-registry";
import type {
  CapabilityCatalogCommand,
  CapabilityCatalogTool,
  CapabilityToolOption,
  SkillOption,
  ThreadInvocationRequest,
} from "@sourceweft/sdk";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { RawImage } from "../../../../_components/raw-image";
import {
  getPromptInputActionIcon,
  getSerializableActionIcon,
  type PromptInputActionIconPayload,
} from "../action-icons";
import type { SourceItem } from "../source-types";
import { ComposerDictationButton } from "./dictation/dictation-button";
import { ComposerCaptureSlot } from "./composer-capture";
import { ComposerMoreMenu } from "./composer-more-menu";
import { ComposerCaptureButtons } from "./composer-capture-buttons";
import { ComposerInsertSlot } from "./composer-insert";
import { ComposerWebPageCards } from "./composer-web-pages";
import { useDictation } from "./dictation/use-dictation";
import { SourceIcon, toAttachmentData } from "./source-rendering";
import {
  buildConfiguredComposerToolsSelection,
  composerOptionValues,
  getConnectorAgentToolNames,
  isCapabilityToolVisibleInComposerOptions,
  isSkillViable,
  mergeChatToolsSelection,
  skillActivatedToolNames,
  skillSupportsConnector,
  MAX_SELECTED_SKILL_IDS_PER_TURN,
  thinkingEffortOptions,
  toggleSkillSelection,
} from "./tool-selection";
import type {
  ChatSendInput,
  ChatSkillItem,
  ChatToolName,
  ChatToolSelection,
  ChatToolsSelection,
  CapabilityCatalog,
  PromptThinkingCapabilities,
  PromptThinkingSettings,
  ThinkingEffort,
} from "./types";
import {
  buildSkillSlashCommandFamilies,
  capabilityCommandDisplayLabel,
  isCapabilityCatalogSlashCommand,
} from "./capability-slash-command";
import {
  composerOptionsStatesEqual,
  EMPTY_COMPOSER_OPTIONS,
  normalizeComposerOptionsState,
  type ComposerOptionsState,
  type ComposerOptionOverrides,
  type ComposerOptionValue,
  type ComposerToolEnabledOverrides,
} from "./composer-options";

type ComposerSlashCommandMeta =
  | {
      kind: "tool-command";
      tool: ChatToolName;
    }
  | {
      command: CapabilityCatalogCommand;
      kind: "capability-tool-command";
      tool?: CapabilityCatalogTool;
    }
  | {
      command: CapabilityCatalogCommand;
      kind: "capability-skill-command";
      skill: ChatSkillItem;
    }
  | {
      kind: "skill";
      skill: ChatSkillItem;
    };

/** A toggle that is on: tinted, so only Send looks like the main action. */
const TOOL_ON_CLASS =
  "bg-blue-500/15 text-blue-600 hover:bg-blue-500/20 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-400";

function commandDisplayNameFallback(command: ChatSendInput["command"]) {
  if (!command?.name) {
    return "";
  }
  const legacyDisplayName = sanitizeCommandDisplayName(command.displayName);
  if (legacyDisplayName) {
    return legacyDisplayName;
  }
  const normalized = command.name.startsWith("/")
    ? command.name
    : `/${command.name}`;
  if (command.kind === "tool" || command.toolName) {
    return (
      getAgentToolSlashCommand(
        command.toolName ?? normalized.replace(/^\//, ""),
      )?.displayName ?? normalized
    );
  }
  const name =
    command.commandName ??
    normalized.replace(/^\//, "").split(":")[0] ??
    normalized;
  return name
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function humanizeCommandName(value: string) {
  return value
    .replace(/^\//, "")
    .split(":")
    .pop()!
    .split(/[.\-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function sanitizeCommandDisplayName(displayName: string | undefined) {
  const trimmed = displayName?.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.startsWith("/") ? humanizeCommandName(trimmed) : trimmed;
}

function commandKindForPromptInput(
  command: ChatSendInput["command"],
): PromptInputSlashCommand["kind"] {
  return command?.kind === "tool" || command?.toolName ? "tool" : "skill";
}

function getCapabilityCommandIcon(
  command: Pick<CapabilityCatalogCommand, "iconName" | "iconTone"> | undefined,
): PromptInputActionIconPayload {
  return command?.iconName
    ? {
        iconName: command.iconName,
        ...(command.iconTone ? { iconTone: command.iconTone } : {}),
      }
    : {};
}

function createPromptCommandMarker(input: {
  kind: "skill" | "tool";
  label?: string;
  value: string;
}) {
  const normalizedValue = input.value.startsWith("/")
    ? input.value
    : `/${input.value}`;
  const prefix = input.kind === "tool" ? "tool" : "skills";
  const markerValue = encodeURIComponent(normalizedValue.replace(/^\//, ""));
  const label = escapeMarkerLabel(input.label?.trim() || normalizedValue);
  return `[${prefix}:${markerValue}](${label})`;
}

function escapeMarkerLabel(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("]", "\\]")
    .replaceAll(")", "\\)");
}

function createPromptSourceMarker(input: { sourceId: string; title: string }) {
  return `[source:${encodeURIComponent(input.sourceId)}](${escapeMarkerLabel(input.title)})`;
}

function promptSegmentsToMarkerContent(segments: PromptInputSegment[]) {
  return segments
    .map((segment) => {
      if (segment.type === "command") {
        return segment.command.marker;
      }
      if (segment.type === "source") {
        return createPromptSourceMarker({
          sourceId: segment.sourceId,
          title: segment.title,
        });
      }
      return segment.text;
    })
    .join("")
    .trim();
}

function promptSegmentsToUserText(segments: PromptInputSegment[]) {
  return segments
    .map((segment) => {
      if (segment.type === "source") {
        return `@${segment.title}`;
      }
      if (segment.type === "command") {
        return "";
      }
      return segment.text;
    })
    .join("")
    .trim();
}

function uniqueCommandSegments(segments: PromptInputSegment[]) {
  const seen = new Set<string>();
  return segments.filter(
    (segment): segment is Extract<PromptInputSegment, { type: "command" }> => {
      if (segment.type !== "command") {
        return false;
      }
      const key = `${segment.command.kind ?? ""}:${segment.command.value.toLowerCase()}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    },
  );
}

type ResolvedComposerCommand =
  | {
      arguments: string;
      kind: "skill";
      skill: ChatSkillItem;
    }
  | {
      arguments: string;
      kind: "tool-command";
      toolName: string;
      name: `/${string}`;
    }
  | {
      arguments: string;
      displayName: string;
      kind: "capability-skill-command";
      name: `/${string}`;
      skill: ChatSkillItem;
    }
  | {
      arguments: string;
      kind: "capability-tool-invocation";
      name: `/${string}`;
      selectableId: string;
      toolName: string;
    };

type ComposerOptionDescriptor = Pick<
  CapabilityToolOption,
  "id" | "title" | "description" | "valueType" | "defaultValue" | "values"
>;

type Translate = ReturnType<typeof useTranslations>;

function connectorOptionSummary(
  enabled: boolean,
  connectorId: string | null,
  t: Translate,
) {
  if (!connectorId) {
    return t("composer.unavailable");
  }
  return enabled ? t("composer.on") : t("composer.off");
}

function normalizeSlashValue(value: string) {
  const trimmed = value.trim();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function normalizeCapabilityCommandLookup(value: string) {
  return value.trim().replace(/^\//, "").toLowerCase();
}

function primaryCapabilityCommandValue(command: CapabilityCatalogCommand) {
  const primary =
    command.aliases.find((alias) => alias.trim().length > 0) ??
    command.action.targetId ??
    command.contributionId;
  return normalizeSlashValue(primary);
}

function capabilityCommandLookups(command: CapabilityCatalogCommand) {
  return [command.action.targetId, command.contributionId, ...command.aliases]
    .map(normalizeCapabilityCommandLookup)
    .filter(Boolean);
}

function isWebAccessToolName(toolName: string) {
  return (
    toolName === AGENT_TOOL_NAMES.webSearch ||
    toolName === AGENT_TOOL_NAMES.webFetch
  );
}

function capabilityOptionValueKey(value: ComposerOptionValue | undefined) {
  return value === undefined ? "" : `${typeof value}:${String(value)}`;
}

function capabilityOptionValueLabel(
  option: ComposerOptionDescriptor,
  value: ComposerOptionValue | undefined,
  t: Translate,
) {
  const configured = option.values.find(
    (candidate) => candidate.value === value,
  );
  if (configured?.label) {
    return configured.label;
  }
  if (typeof value === "boolean") {
    return value ? t("composer.on") : t("composer.off");
  }
  return value === undefined ? t("composer.default") : String(value);
}

function capabilityOptionDefaultValue(option: ComposerOptionDescriptor) {
  if (option.defaultValue !== undefined) {
    return option.defaultValue;
  }
  return option.valueType === "boolean" ? false : undefined;
}

/**
 * Thrown from the submit handler when send is pressed while dictation is still
 * active. PromptInput discards a submit whose `onSubmit` throws, leaving the
 * editor text, attachments and saved draft exactly as they were; a normal
 * return would be treated as a successful send and would clear them. PromptInput
 * catches this inside its own submit handler, so it never surfaces as an error.
 */
class DictationActiveSubmitError extends Error {
  constructor() {
    super("submit ignored while dictation is active");
    this.name = "DictationActiveSubmitError";
  }
}

function ComposerBody({
  onRegisterContinuationInput,
  draftKey,
  draftPaused = false,
  workingFolderSlot,
  isEditing = false,
  placeholder,
  onSubmit,
  onCancelEditing,
  className,
  initialAttachments = [],
  initialInput = "",
  initialCommand = null,
  inputKey,
  allSources = [],
  sourceMentionLoader,
  selectedSources = [],
  availableSkills = [],
  selectedSkillIds = [],
  selectedMcpInstallIds = [],
  selectedMcpToolIds = [],
  unreachableMcpServers = [],
  onRetryMcpServer,
  onMcpSelectionChange,
  capabilityCatalog,
  onRemoveSource,
  onSkillSelectionChange,
  submitDisabled = false,
  searchEnabled = false,
  onSearchEnabledChange,
  onType,
  thinkingCapabilities,
  thinkingSettings = { mode: "auto" as const, effort: "medium" as const },
  onThinkingSettingsChange,
  modelCapabilities,
  notionConnectorId = null,
  activeConnectorIds,
  connectorToolsEnabled = {},
  disabledToolNames = [],
  onDisabledToolNamesChange,
  onStopStreaming,
  stopPending = false,
  isStopping = false,
  composerOptions = EMPTY_COMPOSER_OPTIONS,
  onComposerOptionsChange,
  dictationWorkspaceId = null,
  webPagesKey,
  onSaveWebPage,
}: {
  onRegisterContinuationInput?: (
    builder: AgentContinuationInputBuilder | null,
  ) => void;
  draftKey?: string;
  draftPaused?: boolean;
  workingFolderSlot?: import("react").ReactNode;
  isEditing?: boolean;
  placeholder?: string;
  onSubmit?: (
    message: PromptInputMessage,
    tools?: ChatToolsSelection,
    command?: ChatSendInput["command"],
    skillIds?: string[],
    content?: string,
    invocation?: ChatSendInput["invocation"],
  ) => void;
  onCancelEditing?: () => void;
  className?: string;
  initialAttachments?: (FileUIPart & { id: string })[];
  initialInput?: string;
  initialCommand?: ChatSendInput["command"] | null;
  inputKey?: string | number;
  allSources?: SourceItem[];
  sourceMentionLoader?: PromptInputMentionSourceLoader;
  selectedSources?: SourceItem[];
  availableSkills?: ChatSkillItem[];
  selectedSkillIds?: string[];
  selectedMcpInstallIds?: string[];
  selectedMcpToolIds?: string[];
  /** Selected MCP servers the latest reply was written without. */
  unreachableMcpServers?: McpUnavailableServer[];
  /** Tries one server again now; resolves true when it answered. */
  onRetryMcpServer?: (installId: string) => Promise<boolean>;
  onMcpSelectionChange?: (selection: {
    installIds: string[];
    toolIds: string[];
  }) => void;
  capabilityCatalog?: CapabilityCatalog | null;
  onRemoveSource?: (id: string) => void;
  onSkillSelectionChange?: (skillIds: string[]) => void;
  submitDisabled?: boolean;
  onType?: () => void;
  searchEnabled?: boolean;
  onSearchEnabledChange?: (enabled: boolean) => void;
  thinkingCapabilities?: PromptThinkingCapabilities;
  thinkingSettings?: PromptThinkingSettings;
  onThinkingSettingsChange?: (settings: PromptThinkingSettings) => void;
  /**
   * What the selected models advertise, keyed by the annotation key each
   * capability chose. Opaque to the composer — it is only ever walked by the
   * path an option's `modelValues` pointer names.
   */
  modelCapabilities?: Record<string, unknown>;
  imageModelAvailable?: boolean;
  imageModelAlias?: string | null;
  notionConnectorId?: string | null;
  activeConnectorIds?: Record<string, string | null>;
  connectorToolsEnabled?: Record<string, boolean>;
  disabledToolNames?: ChatToolName[];
  onDisabledToolNamesChange?: (toolNames: ChatToolName[]) => void;
  onStopStreaming?: () => void;
  /**
   * Whether a run is active is not known yet: hold the Stop slot with a
   * disabled Stop (never Send) until it resolves to a live Stop or to Send.
   */
  stopPending?: boolean;
  isStopping?: boolean;
  composerOptions?: ComposerOptionsState;
  onComposerOptionsChange?: (options: ComposerOptionsState) => void;
  /** Workspace whose dictation availability gates the microphone button. */
  dictationWorkspaceId?: string | null;
  /**
   * Where this message's web page attachments wait (`webPagesKey`). Whoever
   * sends the message reads them from there and removes what it sent.
   */
  webPagesKey?: string;
  onSaveWebPage?: (page: PendingWebPage) => void;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const hasWebPages = usePendingWebPages(webPagesKey).length > 0;
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The dictation hook lives inside the PromptInputProvider (it needs the
  // controller), while onSubmit and the editor's onKeyDown are written here.
  // The slot below publishes the live dictation control up through this ref.
  const dictationControlRef = useRef<DictationControl>({
    active: false,
    stop: () => Promise.resolve(),
  });
  const [mcpRetry, setMcpRetry] = useState<
    Record<string, "pending" | "failed">
  >({});
  const retryMcp = (installId: string) => {
    if (!onRetryMcpServer) return;
    setMcpRetry((current) => ({ ...current, [installId]: "pending" }));
    onRetryMcpServer(installId)
      .catch(() => false)
      .then((reached) =>
        setMcpRetry((current) => {
          const next = { ...current };
          if (reached) delete next[installId];
          else next[installId] = "failed";
          return next;
        }),
      );
  };
  const [draftText, setDraftText] = useState(initialInput);
  const [draftSegments, setDraftSegments] = useState<PromptInputSegment[]>([]);
  const normalizedComposerOptions = useMemo(
    () => normalizeComposerOptionsState(composerOptions),
    [composerOptions],
  );
  const [capabilityOptionOverrides, setCapabilityOptionOverrides] =
    useState<ComposerOptionOverrides>(
      normalizedComposerOptions.capabilityOptionOverrides,
    );
  const [skillOptionOverrides, setSkillOptionOverrides] =
    useState<ComposerOptionOverrides>(
      normalizedComposerOptions.skillOptionOverrides,
    );
  const [capabilityToolEnabledOverrides, setCapabilityToolEnabledOverrides] =
    useState<ComposerToolEnabledOverrides>(
      normalizedComposerOptions.capabilityToolEnabledOverrides,
    );
  const activeComposerOptions = useMemo<ComposerOptionsState>(
    () => ({
      capabilityOptionOverrides,
      capabilityToolEnabledOverrides,
      skillOptionOverrides,
    }),
    [
      capabilityOptionOverrides,
      capabilityToolEnabledOverrides,
      skillOptionOverrides,
    ],
  );
  const normalizedComposerOptionsKey = useMemo(
    () => JSON.stringify(normalizedComposerOptions),
    [normalizedComposerOptions],
  );
  const [composerSessionKey, setComposerSessionKey] = useState(0);
  const previousEditingRef = useRef(isEditing);
  const lastEmittedComposerOptionsRef = useRef<ComposerOptionsState>(
    normalizedComposerOptions,
  );
  const skipNextComposerOptionsEmitRef = useRef(false);
  const disabledToolNameSet = useMemo(
    () => new Set(disabledToolNames),
    [disabledToolNames],
  );
  const resolvedConnectorIds: Record<string, string | null> = useMemo(
    () => ({
      ...activeConnectorIds,
      ...(notionConnectorId ? { notion: notionConnectorId } : {}),
    }),
    [activeConnectorIds, notionConnectorId],
  );
  const connectorTypes = useMemo(
    () =>
      Object.keys(resolvedConnectorIds).filter(
        (type) => resolvedConnectorIds[type] !== null,
      ),
    [resolvedConnectorIds],
  );
  const mentionSources = useMemo(
    () =>
      allSources.filter((source) =>
        selectedSources.every((selected) => selected.id !== source.id),
      ),
    [allSources, selectedSources],
  );
  const effectiveSelectedSkillIds = useMemo(
    () =>
      selectedSkillIds.filter((skillId) => {
        const skill = availableSkills.find((item) => item.id === skillId);
        if (!skill) return true;
        // Filter out skills whose activated tools are all disabled
        if (!isSkillViable(skill, disabledToolNameSet)) return false;
        // Filter skills with connector tools that are disabled
        for (const connectorType of connectorTypes) {
          if (
            !connectorToolsEnabled[connectorType] &&
            skillSupportsConnector(skill, connectorType)
          ) {
            return false;
          }
        }
        return true;
      }),
    [
      availableSkills,
      connectorToolsEnabled,
      connectorTypes,
      disabledToolNameSet,
      selectedSkillIds,
    ],
  );
  const effectiveSelectedSkillIdSet = useMemo(
    () => new Set(effectiveSelectedSkillIds),
    [effectiveSelectedSkillIds],
  );
  const activeSlashSkills = useMemo(
    () =>
      availableSkills.filter((skill) =>
        effectiveSelectedSkillIdSet.has(skill.id),
      ),
    [availableSkills, effectiveSelectedSkillIdSet],
  );
  const capabilityCatalogTools = useMemo(
    () => capabilityCatalog?.tools ?? [],
    [capabilityCatalog],
  );
  const visibleCapabilityTools = useMemo(
    () =>
      capabilityCatalogTools.filter((tool) =>
        isCapabilityToolVisibleInComposerOptions(tool),
      ),
    [capabilityCatalogTools],
  );
  const visibleCapabilityToolNameSet = useMemo(
    () => new Set(visibleCapabilityTools.map((tool) => tool.toolName)),
    [visibleCapabilityTools],
  );
  const capabilityToolByName = useMemo(() => {
    const map = new Map<string, CapabilityCatalogTool>();
    for (const tool of capabilityCatalogTools) {
      map.set(tool.toolName, tool);
    }
    return map;
  }, [capabilityCatalogTools]);
  const capabilityCommands = useMemo(
    () => capabilityCatalog?.commands ?? [],
    [capabilityCatalog],
  );
  const capabilityCommandByLookup = useMemo(() => {
    const map = new Map<string, CapabilityCatalogCommand>();
    for (const command of capabilityCommands) {
      if (!isCapabilityCatalogSlashCommand(command)) {
        continue;
      }
      if (
        command.action.kind === "tool" &&
        isWebAccessToolName(command.action.targetId) &&
        !searchEnabled
      ) {
        continue;
      }
      for (const lookup of capabilityCommandLookups(command)) {
        map.set(lookup, command);
      }
    }
    return map;
  }, [capabilityCommands, searchEnabled]);
  const activeSlashSkillByName = useMemo(() => {
    const map = new Map<string, ChatSkillItem>();
    for (const skill of activeSlashSkills) {
      map.set(skill.name.toLowerCase(), skill);
      map.set(skill.slug.toLowerCase(), skill);
    }
    return map;
  }, [activeSlashSkills]);
  const capabilitySkillCommandBySkillId = useMemo(() => {
    const map = new Map<string, CapabilityCatalogCommand>();
    for (const command of capabilityCommands) {
      if (
        command.action.kind !== "skill" ||
        !isCapabilityCatalogSlashCommand(command)
      ) {
        continue;
      }
      const skill = activeSlashSkillByName.get(
        command.action.targetId.toLowerCase(),
      );
      if (skill) {
        map.set(skill.id, command);
      }
    }
    return map;
  }, [activeSlashSkillByName, capabilityCommands]);
  const builtinSkills = useMemo(
    () => availableSkills.filter((skill) => skill.sourceType === "builtin"),
    [availableSkills],
  );
  const builtinSkillsWithOptions = useMemo(
    () => builtinSkills.filter((skill) => (skill.options?.length ?? 0) > 0),
    [builtinSkills],
  );
  const builtinSkillWithOptionsIdSet = useMemo(
    () => new Set(builtinSkillsWithOptions.map((skill) => skill.id)),
    [builtinSkillsWithOptions],
  );
  const capabilityToolsWithOptions = useMemo(
    () =>
      visibleCapabilityTools.filter((tool) =>
        tool.options.some((option) => option.target?.path),
      ),
    [visibleCapabilityTools],
  );
  const buildContinuationInput = useCallback<AgentContinuationInputBuilder>(
    (content) => {
      if (isEditing || isStopping || submitDisabled) return null;
      const turnSkills = availableSkills.filter((skill) =>
        effectiveSelectedSkillIds.includes(skill.id),
      );
      const tools = buildConfiguredComposerToolsSelection({
        disabledToolNames,
        selectedSkills: turnSkills,
        activeConnectorIds: resolvedConnectorIds,
        connectorToolsEnabled,
        capabilityToolsWithOptions,
        visibleCapabilityTools,
        options: activeComposerOptions,
      });
      return {
        content,
        skillIds: effectiveSelectedSkillIds,
        tools:
          selectedMcpInstallIds.length || selectedMcpToolIds.length
            ? {
                ...tools,
                mcp: {
                  enabled: true,
                  installIds: selectedMcpInstallIds,
                  toolIds: selectedMcpToolIds,
                },
              }
            : tools,
      };
    },
    [
      isEditing,
      isStopping,
      submitDisabled,
      availableSkills,
      effectiveSelectedSkillIds,
      disabledToolNames,
      resolvedConnectorIds,
      connectorToolsEnabled,
      capabilityToolsWithOptions,
      visibleCapabilityTools,
      selectedMcpInstallIds,
      selectedMcpToolIds,
      activeComposerOptions,
    ],
  );
  // Registration does not submit or replace the user's draft. A click in the
  // conversation uses the same current selection builders as a normal send.
  useLayoutEffect(() => {
    onRegisterContinuationInput?.(buildContinuationInput);
    return () => onRegisterContinuationInput?.(null);
  }, [onRegisterContinuationInput, buildContinuationInput]);

  const capabilityOptionOverrideCount = useMemo(
    () =>
      Object.entries(capabilityOptionOverrides).reduce(
        (count, [toolName, toolOptions]) =>
          !visibleCapabilityToolNameSet.has(toolName)
            ? count
            : count +
              Object.values(toolOptions).filter((value) => value !== undefined)
                .length,
        0,
      ),
    [capabilityOptionOverrides, visibleCapabilityToolNameSet],
  );
  const capabilityToolToggleChangedCount = useMemo(
    () =>
      visibleCapabilityTools.filter((tool) => {
        const override = capabilityToolEnabledOverrides[tool.toolName];
        if (override !== undefined) {
          return true;
        }
        return (
          disabledToolNameSet.has(tool.toolName as ChatToolName) &&
          isAgentToolEnabledByDefault(tool.toolName)
        );
      }).length,
    [
      visibleCapabilityTools,
      capabilityToolEnabledOverrides,
      disabledToolNameSet,
    ],
  );
  const skillOptionOverrideCount = useMemo(
    () =>
      Object.entries(skillOptionOverrides).reduce(
        (count, [skillId, options]) =>
          !builtinSkillWithOptionsIdSet.has(skillId)
            ? count
            : count +
              Object.values(options).filter((value) => value !== undefined)
                .length,
        0,
      ),
    [builtinSkillWithOptionsIdSet, skillOptionOverrides],
  );

  const connectorToolChanged = connectorTypes.some(
    (type) => connectorToolsEnabled[type] === false,
  );
  const optionCount =
    (connectorToolChanged ? 1 : 0) +
    (selectedMcpInstallIds.length > 0 || selectedMcpToolIds.length > 0
      ? 1
      : 0) +
    (thinkingSettings.mode !== "off" && thinkingSettings.mode !== "auto"
      ? 1
      : 0) +
    skillOptionOverrideCount +
    capabilityToolToggleChangedCount +
    capabilityOptionOverrideCount;

  const supportsThinking = thinkingCapabilities?.supportsThinking === true;
  const activeThinkingSettings = supportsThinking
    ? thinkingSettings
    : { mode: "auto" as const, effort: "medium" as const };
  const thinkingEnabled = activeThinkingSettings.mode !== "off";
  const supportedThinkingEfforts = thinkingEffortOptions.filter((option) =>
    (thinkingCapabilities?.supportedEfforts ?? []).includes(option.value),
  );
  const selectedThinkingValue =
    activeThinkingSettings.mode === "off"
      ? "off"
      : activeThinkingSettings.mode === "effort"
        ? activeThinkingSettings.effort
        : "auto";

  const slashCommandOptions = useMemo<PromptInputSlashCommand[]>(() => {
    // Dynamic connector tool commands — iterates all active connector types
    const connectorToolCommands: PromptInputSlashCommand[] =
      connectorTypes.flatMap((connectorType) => {
        const toolNames = getConnectorAgentToolNames(connectorType);
        if (toolNames.length === 0) return [];
        const childCommands = toolNames.flatMap((toolName) => {
          const slash = getAgentToolSlashCommand(toolName);
          return slash
            ? [
                {
                  description: slash.description,
                  group: connectorType,
                  id: `tool-command:${toolName}`,
                  ...getPromptInputActionIcon(toolName),
                  kind: "tool" as const,
                  label: slash.displayName,
                  meta: {
                    kind: "tool-command",
                    tool: toolName as ChatToolName,
                  } satisfies ComposerSlashCommandMeta,
                  value: `/${toolName as ChatToolName}`,
                },
              ]
            : [];
        });
        if (childCommands.length === 0) return [];
        const firstIconTool = toolNames[0];
        return [
          {
            children: childCommands,
            description: t("composer.slashUseConnectorTools", {
              connector: connectorType,
            }),
            group: t("composer.slashGroup.tools"),
            id: `tool-group:${connectorType}`,
            ...(firstIconTool ? getPromptInputActionIcon(firstIconTool) : {}),
            kind: "tool" as const,
            label:
              connectorType.charAt(0).toUpperCase() + connectorType.slice(1),
            value: `/${connectorType}`,
          },
        ];
      });
    const allConnectorCommands: PromptInputSlashCommand[] = [
      ...connectorToolCommands,
    ];
    const capabilityCommandOptions: PromptInputSlashCommand[] = [];
    for (const command of capabilityCommands) {
      if (!isCapabilityCatalogSlashCommand(command)) {
        continue;
      }
      if (
        command.action.kind === "tool" &&
        isWebAccessToolName(command.action.targetId) &&
        !searchEnabled
      ) {
        continue;
      }
      const value = primaryCapabilityCommandValue(command);
      if (command.action.kind === "tool") {
        const tool = capabilityToolByName.get(command.action.targetId);
        capabilityCommandOptions.push({
          description: tool?.description,
          group: command.category ?? t("composer.slashGroup.tools"),
          id: `capability-command:${command.id}`,
          ...getPromptInputActionIcon(command.action.targetId),
          kind: "tool" as const,
          label: capabilityCommandDisplayLabel(command),
          meta: {
            command,
            kind: "capability-tool-command",
            ...(tool ? { tool } : {}),
          } satisfies ComposerSlashCommandMeta,
          value,
        });
        continue;
      }
    }
    const skillFamilyCommands = buildSkillSlashCommandFamilies({
      commands: capabilityCommands,
      skills: activeSlashSkills,
    }).map((item): PromptInputSlashCommand => {
      if (item.kind === "capability-skill-command") {
        return {
          description: item.skill.description,
          group: item.command.category ?? t("composer.slashGroup.skills"),
          id: `capability-command:${item.command.id}`,
          ...getCapabilityCommandIcon(item.command),
          kind: "skill" as const,
          label:
            capabilityCommandDisplayLabel(item.command) ||
            item.skill.displayName,
          meta: {
            command: item.command,
            kind: "capability-skill-command",
            skill: item.skill,
          } satisfies ComposerSlashCommandMeta,
          value: primaryCapabilityCommandValue(item.command),
        };
      }
      return {
        description: item.skill.description,
        group: t("composer.slashGroup.skills"),
        id: `skill:${item.skill.id}`,
        kind: "skill" as const,
        label: item.skill.displayName,
        meta: {
          kind: "skill",
          skill: item.skill,
        } satisfies ComposerSlashCommandMeta,
        value: `/${item.skill.slug}`,
      };
    });
    return [
      ...capabilityCommandOptions,
      ...allConnectorCommands,
      ...skillFamilyCommands,
    ];
  }, [
    activeSlashSkills,
    capabilityCommands,
    capabilityToolByName,
    connectorTypes,
    searchEnabled,
    t,
  ]);
  function supportsSkillSlash(
    skill: ChatSkillItem | undefined,
  ): skill is ChatSkillItem {
    return Boolean(
      skill && skill.slash !== false && skill.slashConfig?.enabled !== false,
    );
  }

  const initialPromptSegments = useMemo<PromptInputSegment[]>(() => {
    const commandName = initialCommand?.name?.trim();
    const textSegments: PromptInputSegment[] = [];
    if (!commandName) {
      return textSegments;
    }
    const canonicalName = commandName.startsWith("/")
      ? commandName
      : `/${commandName}`;
    const command = initialCommand;
    if (!command) {
      return textSegments;
    }
    return [
      {
        command: {
          ...(commandKindForPromptInput(command) === "tool"
            ? getSerializableActionIcon(canonicalName)
            : {}),
          kind: commandKindForPromptInput(command) ?? "skill",
          label: commandDisplayNameFallback(command),
          marker: createPromptCommandMarker({
            kind: commandKindForPromptInput(command) ?? "skill",
            label: commandDisplayNameFallback(command),
            value: canonicalName,
          }),
          value: canonicalName,
        },
        type: "command",
      },
      ...(initialInput
        ? [{ text: ` ${initialInput}`, type: "text" } as const]
        : []),
    ];
  }, [initialCommand, initialInput]);
  function updateThinkingSettings(next: PromptThinkingSettings) {
    if (!supportsThinking) {
      return;
    }
    onThinkingSettingsChange?.(next);
  }

  function toggleThinking() {
    if (!activeThinkingSettings) {
      return;
    }

    updateThinkingSettings({
      ...activeThinkingSettings,
      mode: activeThinkingSettings.mode === "off" ? "auto" : "off",
    });
  }

  function updateToolEnabled(toolName: ChatToolName, next: boolean) {
    const nextDisabledTools = next
      ? disabledToolNames.filter((candidate) => candidate !== toolName)
      : Array.from(new Set([...disabledToolNames, toolName]));
    onDisabledToolNamesChange?.(nextDisabledTools);
    if (!next) {
      // Remove skills whose activated tools are all now disabled
      const newDisabledSet = new Set(nextDisabledTools);
      const remainingSkillIds = selectedSkillIds.filter((skillId) => {
        const skill = availableSkills.find((item) => item.id === skillId);
        return !skill || isSkillViable(skill, newDisabledSet);
      });
      if (remainingSkillIds.length !== selectedSkillIds.length) {
        onSkillSelectionChange?.(remainingSkillIds);
      }
    }
  }

  function updateSkillSelected(skill: ChatSkillItem, next: boolean) {
    if (next) {
      const activatedTools = new Set(skillActivatedToolNames(skill));
      if (activatedTools.size > 0) {
        const nextDisabledTools = disabledToolNames.filter(
          (toolName) => !activatedTools.has(toolName),
        );
        if (nextDisabledTools.length !== disabledToolNames.length) {
          onDisabledToolNamesChange?.(nextDisabledTools);
        }
      }
      const { skillIds, wasLimited } = toggleSkillSelection({
        currentSkillIds: selectedSkillIds,
        selected: true,
        skillId: skill.id,
      });
      if (wasLimited) {
        toast.info(
          t("composer.skillLimit", { max: MAX_SELECTED_SKILL_IDS_PER_TURN }),
        );
        return;
      }
      onSkillSelectionChange?.(skillIds);
      return;
    }

    onSkillSelectionChange?.(
      selectedSkillIds.filter((skillId) => skillId !== skill.id),
    );
  }

  function getCapabilityToolEnabled(tool: CapabilityCatalogTool) {
    const override = capabilityToolEnabledOverrides[tool.toolName];
    if (override !== undefined) {
      return override;
    }
    if (disabledToolNameSet.has(tool.toolName as ChatToolName)) {
      return false;
    }
    return isAgentToolEnabledByDefault(tool.toolName);
  }

  function updateCapabilityToolEnabled(
    tool: CapabilityCatalogTool,
    next: boolean,
  ) {
    const defaultEnabled = isAgentToolEnabledByDefault(tool.toolName);
    setCapabilityToolEnabledOverrides((current) => {
      const updated = { ...current };
      if (next === defaultEnabled) {
        delete updated[tool.toolName];
      } else {
        updated[tool.toolName] = next;
      }
      return updated;
    });

    if (
      defaultEnabled ||
      next ||
      disabledToolNameSet.has(tool.toolName as ChatToolName)
    ) {
      updateToolEnabled(tool.toolName as ChatToolName, next);
    }
  }

  function resetCapabilityToolEnabled(tool: CapabilityCatalogTool) {
    setCapabilityToolEnabledOverrides((current) => {
      if (current[tool.toolName] === undefined) {
        return current;
      }
      const updated = { ...current };
      delete updated[tool.toolName];
      return updated;
    });

    if (isAgentToolEnabledByDefault(tool.toolName)) {
      updateToolEnabled(tool.toolName as ChatToolName, true);
      return;
    }

    if (disabledToolNameSet.has(tool.toolName as ChatToolName)) {
      onDisabledToolNamesChange?.(
        disabledToolNames.filter((toolName) => toolName !== tool.toolName),
      );
    }
  }

  function updateConnectorToolsEnabled(connectorType: string, next: boolean) {
    const toolNames = getConnectorAgentToolNames(connectorType);
    const nextDisabledTools: ChatToolName[] = next
      ? disabledToolNames.filter(
          (toolName) => !hasAgentToolCapability(toolName, connectorType),
        )
      : (Array.from(
          new Set([
            ...disabledToolNames,
            ...(toolNames as readonly ChatToolName[]),
          ]),
        ) as ChatToolName[]);
    onDisabledToolNamesChange?.(nextDisabledTools);
    if (!next) {
      const remainingSkillIds = selectedSkillIds.filter((skillId) => {
        const skill = availableSkills.find((item) => item.id === skillId);
        return !skill || !skillSupportsConnector(skill, connectorType);
      });
      if (remainingSkillIds.length !== selectedSkillIds.length) {
        onSkillSelectionChange?.(remainingSkillIds);
      }
    }
  }

  /**
   * The values to offer for one option, narrowed to what the selected model
   * supports.
   *
   * One function for both the capability-tool picker and the skill picker,
   * because neither has anything capability-specific left to say: the option
   * carries a `modelValues` pointer into the model's advertised capabilities,
   * and this resolves it. Nothing here knows which tool the option belongs to
   * or what the option means, so a new capability with model-constrained
   * options needs no edit in this file.
   */
  function getComposerOptionValues(option: CapabilityToolOption | SkillOption) {
    return composerOptionValues(option, modelCapabilities);
  }

  function getCapabilityOptionValue(
    tool: CapabilityCatalogTool,
    option: CapabilityToolOption,
  ) {
    return (
      capabilityOptionOverrides[tool.toolName]?.[option.id] ??
      capabilityOptionDefaultValue(option)
    );
  }

  function getSkillOptionValue(skill: ChatSkillItem, option: SkillOption) {
    return (
      skillOptionOverrides[skill.id]?.[option.id] ??
      capabilityOptionDefaultValue(option)
    );
  }

  function updateCapabilityOption(
    tool: CapabilityCatalogTool,
    option: CapabilityToolOption,
    value: ComposerOptionValue,
  ) {
    setCapabilityOptionOverrides((current) => {
      const defaultValue = capabilityOptionDefaultValue(option);
      const toolOptions = { ...(current[tool.toolName] ?? {}) };
      if (value === defaultValue) {
        delete toolOptions[option.id];
      } else {
        toolOptions[option.id] = value;
      }
      const next = { ...current };
      if (Object.values(toolOptions).some((item) => item !== undefined)) {
        next[tool.toolName] = toolOptions;
      } else {
        delete next[tool.toolName];
      }
      return next;
    });
  }

  function updateSkillOption(
    skill: ChatSkillItem,
    option: SkillOption,
    value: ComposerOptionValue,
  ) {
    setSkillOptionOverrides((current) => {
      const defaultValue = capabilityOptionDefaultValue(option);
      const skillOptions = { ...(current[skill.id] ?? {}) };
      if (value === defaultValue) {
        delete skillOptions[option.id];
      } else {
        skillOptions[option.id] = value;
      }
      const next = { ...current };
      if (Object.values(skillOptions).some((item) => item !== undefined)) {
        next[skill.id] = skillOptions;
      } else {
        delete next[skill.id];
      }
      return next;
    });
  }

  function resetCapabilityToolOptions(tool: CapabilityCatalogTool) {
    setCapabilityOptionOverrides((current) => {
      if (!current[tool.toolName]) {
        return current;
      }
      const next = { ...current };
      delete next[tool.toolName];
      return next;
    });
  }

  function resetSkillOptions(skill: ChatSkillItem) {
    setSkillOptionOverrides((current) => {
      if (!current[skill.id]) {
        return current;
      }
      const next = { ...current };
      delete next[skill.id];
      return next;
    });
  }

  function buildCommandSkillIds(skill: ChatSkillItem | undefined) {
    return skill ? [skill.id] : [];
  }

  function resolveTokenCommand(
    commandName: string,
    argumentsText = "",
  ): ResolvedComposerCommand | null {
    const normalizedCommandName = normalizeSlashValue(commandName);
    const normalizedToolName = normalizedCommandName
      .replace(/^\//, "")
      .toLowerCase();
    const args = argumentsText.trim();
    const capabilityCommand = capabilityCommandByLookup.get(normalizedToolName);
    if (capabilityCommand?.action.kind === "tool") {
      const name = primaryCapabilityCommandValue(
        capabilityCommand,
      ) as `/${string}`;
      if (capabilityCommand.hasWorkflow) {
        return {
          arguments: args,
          kind: "tool-command",
          name,
          toolName: capabilityCommand.action.targetId,
        };
      }
      return {
        arguments: args,
        kind: "capability-tool-invocation",
        name,
        selectableId: capabilityCommand.id,
        toolName: capabilityCommand.action.targetId,
      };
    }
    if (capabilityCommand?.action.kind === "skill") {
      const skill = activeSlashSkillByName.get(
        capabilityCommand.action.targetId.toLowerCase(),
      );
      if (skill && skill.slashConfig?.enabled !== false) {
        return {
          arguments: args,
          displayName: capabilityCommand.title || skill.displayName,
          kind: "capability-skill-command",
          name: primaryCapabilityCommandValue(
            capabilityCommand,
          ) as `/${string}`,
          skill,
        };
      }
    }

    // Check all active connector types for matching tool names
    for (const connectorType of connectorTypes) {
      const toolNames = getConnectorAgentToolNames(connectorType);
      const matchedToolName = toolNames.find(
        (toolName) => toolName.toLowerCase() === normalizedToolName,
      );
      if (matchedToolName) {
        return {
          arguments: args,
          kind: "tool-command",
          name: `/${matchedToolName}`,
          toolName: matchedToolName as ChatToolName,
        };
      }
    }
    const skillActivation = activeSlashSkills.find(
      (skill) =>
        normalizedCommandName.toLowerCase() ===
          `/${skill.slug}`.toLowerCase() && supportsSkillSlash(skill),
    );
    if (skillActivation) {
      return {
        arguments: args,
        kind: "skill",
        skill: skillActivation,
      };
    }

    return null;
  }

  function resolveTokenCommands(
    commands: Array<
      Extract<PromptInputSegment, { type: "command" }>["command"]
    >,
  ) {
    const resolved: ResolvedComposerCommand[] = [];
    const seenSkillIds = new Set<string>();
    const seenTools = new Set<string>();

    for (const command of commands) {
      const commandName = command.value.startsWith("/")
        ? command.value
        : `/${command.value}`;
      const tokenCommand = resolveTokenCommand(commandName);
      if (!tokenCommand) {
        continue;
      }

      if (
        (tokenCommand.kind === "skill" ||
          tokenCommand.kind === "capability-skill-command") &&
        seenSkillIds.has(tokenCommand.skill.id)
      ) {
        continue;
      }
      if (
        (tokenCommand.kind === "tool-command" ||
          tokenCommand.kind === "capability-tool-invocation") &&
        seenTools.has(tokenCommand.name)
      ) {
        continue;
      }

      if (
        tokenCommand.kind === "skill" ||
        tokenCommand.kind === "capability-skill-command"
      ) {
        seenSkillIds.add(tokenCommand.skill.id);
      } else if (
        tokenCommand.kind === "tool-command" ||
        tokenCommand.kind === "capability-tool-invocation"
      ) {
        seenTools.add(tokenCommand.name);
      }
      resolved.push(tokenCommand);
    }

    return resolved;
  }

  useEffect(() => {
    setDraftText(initialInput);
    setDraftSegments(initialPromptSegments);
  }, [initialCommand, initialInput, initialPromptSegments, inputKey]);

  useEffect(() => {
    const next = normalizeComposerOptionsState(normalizedComposerOptions);
    lastEmittedComposerOptionsRef.current = next;
    skipNextComposerOptionsEmitRef.current = true;
    setCapabilityOptionOverrides(next.capabilityOptionOverrides);
    setCapabilityToolEnabledOverrides(next.capabilityToolEnabledOverrides);
    setSkillOptionOverrides(next.skillOptionOverrides);
    // Deliberately keyed on the serialized options: the ref-based skip above
    // must fire once per incoming options change, not on identity churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedComposerOptionsKey]);

  useEffect(() => {
    if (skipNextComposerOptionsEmitRef.current) {
      skipNextComposerOptionsEmitRef.current = false;
      return;
    }
    if (
      composerOptionsStatesEqual(
        activeComposerOptions,
        lastEmittedComposerOptionsRef.current,
      )
    ) {
      return;
    }
    lastEmittedComposerOptionsRef.current = activeComposerOptions;
    onComposerOptionsChange?.(activeComposerOptions);
  }, [activeComposerOptions, onComposerOptionsChange]);

  useEffect(() => {
    if (previousEditingRef.current !== isEditing) {
      previousEditingRef.current = isEditing;
      setComposerSessionKey((value) => value + 1);
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const input = rootRef.current?.querySelector(
        '[data-chat-prompt-editor="true"], textarea[name="message"]',
      ) as HTMLElement | HTMLTextAreaElement | null;
      if (!input) {
        return;
      }

      input.focus();

      if (input instanceof HTMLTextAreaElement) {
        const end = input.value.length;
        input.setSelectionRange(end, end);
        return;
      }

      const selection = window.getSelection();
      if (!selection) {
        return;
      }

      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [isEditing, inputKey]);

  return (
    <div className={cn("chat-composer min-w-0", className)} ref={rootRef}>
      <PromptInputProvider
        initialAttachments={initialAttachments}
        initialInput={initialInput}
        key={`${String(inputKey ?? "composer")}:${composerSessionKey}:${initialAttachments.map((a) => a.id).join(",")}`}
      >
        {draftKey && <DraftMirror draftKey={draftKey} paused={draftPaused} />}
        {/* Where an artifact viewer's "ask in chat" puts its text. */}
        <ComposerInsertSlot />
        {/* Where the extension's captures land. Not while the draft's context
            is still being worked out: its key, and the composer, will change. */}
        {webPagesKey && !draftKey?.endsWith(":initializing") ? (
          <ComposerCaptureSlot webPagesKey={webPagesKey} />
        ) : null}
        <PromptInput
          accept="image/png,image/jpeg,image/webp,image/gif"
          maxFileSize={10 * 1024 * 1024}
          maxFiles={8}
          multiple
          hasExtraContent={hasWebPages}
          submitDisabled={submitDisabled}
          onSubmit={(message) => {
            if (dictationControlRef.current.active) {
              // Send while dictating: stop and keep the pending text, don't send.
              // Throw so PromptInput leaves the editor text, attachments and the
              // saved draft untouched (a normal return would clear them).
              void dictationControlRef.current.stop();
              throw new DictationActiveSubmitError();
            }
            if (submitDisabled) {
              return;
            }
            const submittedSegments = message.segments ?? draftSegments;
            const submittedCommandSegments =
              uniqueCommandSegments(submittedSegments);
            const markerContent =
              promptSegmentsToMarkerContent(submittedSegments);
            const userTextContent = promptSegmentsToUserText(submittedSegments);
            const tokenResolvedCommands = resolveTokenCommands(
              submittedCommandSegments.map((segment) => segment.command),
            );
            const activeCommand =
              [...tokenResolvedCommands]
                .reverse()
                .find(
                  (command) =>
                    command.kind === "skill" ||
                    command.kind === "capability-skill-command",
                ) ?? null;
            const activeToolCommand =
              activeCommand === null
                ? ([...tokenResolvedCommands]
                    .reverse()
                    .find((command) => command.kind === "tool-command") ?? null)
                : null;
            const activeToolInvocation =
              activeCommand === null && activeToolCommand === null
                ? ([...tokenResolvedCommands]
                    .reverse()
                    .find(
                      (command) =>
                        command.kind === "capability-tool-invocation",
                    ) ?? null)
                : null;
            const invokedSkillIds = [
              ...new Set(
                tokenResolvedCommands
                  .flatMap((command) =>
                    command.kind === "skill" ||
                    command.kind === "capability-skill-command"
                      ? buildCommandSkillIds(command.skill)
                      : [],
                  )
                  .filter(Boolean),
              ),
            ].slice(0, 5);
            const optionSelectedSkillIds = effectiveSelectedSkillIds.filter(
              (skillId) => {
                const skill = availableSkills.find(
                  (candidate) => candidate.id === skillId,
                );
                return !skill || skill.sourceType === "builtin";
              },
            );
            const requestSkillIds = [
              ...new Set([...optionSelectedSkillIds, ...invokedSkillIds]),
            ].slice(0, 5);
            const turnSkillIds = [
              ...new Set([...effectiveSelectedSkillIds, ...invokedSkillIds]),
            ];
            const turnSkills = availableSkills.filter((skill) =>
              turnSkillIds.includes(skill.id),
            );
            const submittedMessage = message;
            const commandRequest =
              activeCommand?.kind === "skill"
                ? {
                    arguments: userTextContent,
                    displayName: activeCommand.skill.displayName,
                    kind: "skill" as const,
                    name: `/${activeCommand.skill.slug}`,
                  }
                : activeCommand?.kind === "capability-skill-command"
                  ? {
                      arguments: userTextContent,
                      displayName: activeCommand.displayName,
                      kind: "skill" as const,
                      name: activeCommand.name,
                    }
                  : activeToolCommand?.kind === "tool-command"
                    ? {
                        arguments: userTextContent,
                        kind: "tool" as const,
                        name: activeToolCommand.name,
                        toolName: activeToolCommand.toolName,
                      }
                    : undefined;
            const invocationRequest: ThreadInvocationRequest | undefined =
              activeToolInvocation?.kind === "capability-tool-invocation"
                ? {
                    selectableId: activeToolInvocation.selectableId,
                    userInput: userTextContent,
                  }
                : undefined;
            const toolsWithCapabilityToggles =
              buildConfiguredComposerToolsSelection({
                disabledToolNames,
                selectedSkills: turnSkills,
                activeConnectorIds: resolvedConnectorIds,
                connectorToolsEnabled,
                capabilityToolsWithOptions,
                visibleCapabilityTools,
                options: activeComposerOptions,
              });
            const toolCommandNames = new Set(
              tokenResolvedCommands
                .filter((command) => command.kind === "tool-command")
                .map((command) => command.toolName),
            );
            const toolsWithTokenCommands: ChatToolsSelection | undefined =
              toolCommandNames.size
                ? (() => {
                    const commandTools: ChatToolsSelection = {};
                    for (const toolName of toolCommandNames) {
                      // Enable connector tools whose capability matches
                      if (hasAgentToolCapability(toolName, "notion")) {
                        const connectorTools = commandTools as Record<
                          string,
                          ChatToolSelection | undefined
                        >;
                        connectorTools[toolName] = {
                          ...(connectorTools[toolName] ?? {}),
                          ...(notionConnectorId
                            ? { connectorId: notionConnectorId }
                            : {}),
                          enabled: true,
                        };
                      } else {
                        commandTools[toolName] = {
                          ...(commandTools[toolName] ?? {}),
                          enabled: true,
                        };
                      }
                    }
                    return mergeChatToolsSelection(
                      toolsWithCapabilityToggles,
                      commandTools,
                    );
                  })()
                : toolsWithCapabilityToggles;
            const toolsWithInvokedSkills =
              invokedSkillIds.length > 0
                ? {
                    ...(toolsWithTokenCommands ?? {}),
                    invokedSkillIds,
                  }
                : toolsWithTokenCommands;
            const toolsWithMcp =
              selectedMcpInstallIds.length > 0 || selectedMcpToolIds.length > 0
                ? {
                    ...(toolsWithInvokedSkills ?? {}),
                    mcp: {
                      enabled: true,
                      installIds: selectedMcpInstallIds,
                      toolIds: selectedMcpToolIds,
                    },
                  }
                : toolsWithInvokedSkills;
            (onSubmit ?? (() => undefined))(
              submittedMessage,
              toolsWithMcp,
              commandRequest,
              requestSkillIds,
              markerContent,
              invocationRequest,
            );
            setComposerSessionKey((value) => value + 1);
          }}
        >
          <ComposerAttachmentsHeader
            onRemoveSource={onRemoveSource}
            onSaveWebPage={onSaveWebPage}
            selectedSources={selectedSources}
            webPagesKey={webPagesKey}
          />
          <PromptInputBody>
            <PromptInputMentionEditor
              className="min-h-14 max-h-[min(192px,25svh)]"
              autoFocus={isEditing}
              data-chat-prompt-editor="true"
              initialSegments={initialPromptSegments}
              initialValue={initialInput}
              onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                if (
                  dictationControlRef.current.active &&
                  event.key === "Escape"
                ) {
                  event.preventDefault();
                  void dictationControlRef.current.stop();
                  return;
                }

                if (isEditing && event.key === "Escape") {
                  event.preventDefault();
                  onCancelEditing?.();
                  return;
                }

                if (
                  submitDisabled &&
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                }
              }}
              placeholder={placeholder || t("composer.placeholder")}
              onValueChange={({ segments, text }) => {
                setDraftText(text);
                setDraftSegments(segments);
                if (text.trim().length > 0) {
                  // Throttling lives in the presence hook; the composer stays dumb.
                  onType?.();
                }
              }}
              onSlashCommandSelect={(option: PromptInputSlashCommand) => {
                const meta = option.meta as
                  ComposerSlashCommandMeta | undefined;
                if (!meta) {
                  return;
                }
                if (meta.kind === "tool-command") {
                  return;
                }
                if (meta.kind === "capability-tool-command") {
                  return;
                }
                if (meta.kind === "capability-skill-command") {
                  return;
                }
                if (meta.kind === "skill") {
                  return;
                }
              }}
              slashCommands={slashCommandOptions}
              sourceLoader={sourceMentionLoader}
              sources={mentionSources}
            />
          </PromptInputBody>
          <PromptInputFooter className="border-t-0">
            <PromptInputTools className="@container w-full flex-nowrap gap-2">
              {workingFolderSlot}
              <div className="flex min-w-0 items-center gap-1.5">
                <ComposerMoreMenu
                  captures={Boolean(webPagesKey)}
                  scheduleWorkspaceId={dictationWorkspaceId ?? null}
                />
                {dictationWorkspaceId ? (
                  <span className="contents @max-[26rem]:hidden">
                    <ComposerScheduleButton
                      workspaceId={dictationWorkspaceId}
                    />
                  </span>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <PromptInputButton
                      className={cn(
                        "relative size-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground",
                        optionCount > 0 && TOOL_ON_CLASS,
                      )}
                      size="icon-sm"
                      tooltip={t("composer.options")}
                      type="button"
                      variant={optionCount > 0 ? "secondary" : "ghost"}
                    >
                      <SlidersHorizontal className="size-3.5" />
                      {unreachableMcpServers.length > 0 ? (
                        <span
                          className="-top-0.5 -right-0.5 absolute flex size-3 items-center justify-center rounded-full bg-amber-500 font-semibold text-[8px] text-white"
                          data-testid="composer-mcp-unreachable-badge"
                        >
                          !
                        </span>
                      ) : optionCount > 0 ? (
                        <span className="-top-0.5 -right-0.5 absolute flex size-3 items-center justify-center rounded-full bg-primary text-[8px] text-primary-foreground">
                          {optionCount}
                        </span>
                      ) : null}
                      <span className="sr-only">
                        {unreachableMcpServers.length > 0
                          ? t("composer.mcpUnreachable.buttonLabel")
                          : t("composer.options")}
                      </span>
                    </PromptInputButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-64 p-1">
                    <DropdownMenuLabel className="px-2 py-1.5 text-[11px] text-muted-foreground">
                      {t("composer.options")}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {unreachableMcpServers.length > 0 ? (
                      <>
                        <div
                          className="space-y-1.5 px-2 py-1.5"
                          data-testid="composer-mcp-unreachable"
                          role="status"
                        >
                          {unreachableMcpServers.map((server) => {
                            const installId = server.installId;
                            const retryKey = installId ?? "";
                            const canTurnOff =
                              Boolean(onMcpSelectionChange) &&
                              installId !== undefined &&
                              selectedMcpInstallIds.includes(installId);
                            return (
                              <div
                                className="flex min-w-0 items-center gap-2 text-xs"
                                key={installId ?? server.name}
                              >
                                <Unplug className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-foreground">
                                    {server.name}
                                  </span>
                                  <span className="block text-[11px] text-muted-foreground">
                                    {mcpRetry[retryKey] === "failed"
                                      ? t("composer.mcpUnreachable.stillDown")
                                      : t("composer.mcpUnreachable.status")}
                                  </span>
                                </span>
                                {onRetryMcpServer && installId !== undefined ? (
                                  <button
                                    className="inline-flex h-7 shrink-0 items-center rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
                                    data-testid="composer-mcp-retry"
                                    disabled={mcpRetry[retryKey] === "pending"}
                                    onClick={() => retryMcp(installId)}
                                    type="button"
                                  >
                                    {mcpRetry[retryKey] === "pending"
                                      ? t("composer.mcpUnreachable.retrying")
                                      : t("composer.mcpUnreachable.retry")}
                                  </button>
                                ) : null}
                                {canTurnOff ? (
                                  <button
                                    className="inline-flex h-7 shrink-0 items-center rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    onClick={() =>
                                      onMcpSelectionChange?.({
                                        installIds:
                                          selectedMcpInstallIds.filter(
                                            (id) => id !== installId,
                                          ),
                                        toolIds: selectedMcpToolIds,
                                      })
                                    }
                                    type="button"
                                  >
                                    {t("composer.mcpUnreachable.turnOff")}
                                  </button>
                                ) : null}
                              </div>
                            );
                          })}
                          <p className="text-[11px] text-muted-foreground">
                            {t("composer.mcpUnreachable.retryHint")}
                          </p>
                        </div>
                        <DropdownMenuSeparator />
                      </>
                    ) : null}
                    {connectorTypes.map((connectorType) => {
                      const toolNames =
                        getConnectorAgentToolNames(connectorType);
                      if (toolNames.length === 0) return null;
                      const connectorEnabled =
                        connectorToolsEnabled[connectorType] ?? true;
                      const connectorChanged =
                        connectorEnabled !== undefined && !connectorEnabled;
                      const connectorSummary = connectorOptionSummary(
                        connectorEnabled,
                        resolvedConnectorIds[connectorType] ?? null,
                        t,
                      );
                      const displayName =
                        connectorType.charAt(0).toUpperCase() +
                        connectorType.slice(1);
                      const firstToolName = toolNames[0];
                      return (
                        <Fragment key={connectorType}>
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger className="h-9 min-w-0 overflow-hidden rounded-lg px-2 text-xs whitespace-nowrap">
                              <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                <PromptCommandIcon
                                  className="size-3.5 shrink-0"
                                  fallbackIconName="tool"
                                  {...(firstToolName
                                    ? getPromptInputActionIcon(firstToolName)
                                    : {})}
                                />
                                <span className="shrink-0">{displayName}</span>
                                <span
                                  className={cn(
                                    "ml-auto min-w-0 max-w-[108px] truncate text-right text-muted-foreground",
                                    connectorChanged && "text-primary",
                                  )}
                                >
                                  {connectorSummary}
                                </span>
                              </span>
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="w-64 p-3">
                              <div className="space-y-3">
                                <div className="flex items-center justify-between gap-3">
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-foreground">
                                      {t("composer.connectorTools", {
                                        name: displayName,
                                      })}
                                    </div>
                                  </div>
                                  <Switch
                                    checked={connectorEnabled}
                                    onCheckedChange={(checked) =>
                                      updateConnectorToolsEnabled(
                                        connectorType,
                                        Boolean(checked),
                                      )
                                    }
                                    size="sm"
                                  />
                                </div>
                                <div className="flex items-center justify-between border-border/60 border-t pt-2">
                                  <span className="truncate text-[11px] text-muted-foreground">
                                    {connectorSummary}
                                  </span>
                                  <button
                                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    onClick={() =>
                                      updateConnectorToolsEnabled(
                                        connectorType,
                                        true,
                                      )
                                    }
                                    type="button"
                                  >
                                    <RotateCcw className="size-3" />
                                    {t("composer.reset")}
                                  </button>
                                </div>
                              </div>
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                          <DropdownMenuSeparator />
                        </Fragment>
                      );
                    })}
                    {visibleCapabilityTools.map((tool) => {
                      const toolOptions = tool.options.filter(
                        (option) => option.target?.path,
                      );
                      const overrides =
                        capabilityOptionOverrides[tool.toolName] ?? {};
                      const changedCount = Object.values(overrides).filter(
                        (value) => value !== undefined,
                      ).length;
                      const toolEnabled = getCapabilityToolEnabled(tool);
                      const toolToggleChanged =
                        capabilityToolEnabledOverrides[tool.toolName] !==
                          undefined ||
                        toolEnabled !==
                          isAgentToolEnabledByDefault(tool.toolName);
                      const summary = !toolEnabled
                        ? t("composer.off")
                        : changedCount > 0
                          ? t("composer.changed", { count: changedCount })
                          : capabilityToolEnabledOverrides[tool.toolName] ===
                              true
                            ? t("composer.on")
                            : t("composer.default");
                      const toolChanged = changedCount > 0 || toolToggleChanged;
                      return (
                        <Fragment key={tool.id}>
                          <DropdownMenuSub>
                            <DropdownMenuSubTrigger className="h-9 min-w-0 overflow-hidden rounded-lg px-2 text-xs whitespace-nowrap">
                              <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                <PromptCommandIcon
                                  className="size-3.5 shrink-0"
                                  fallbackIconName="tool"
                                  {...getPromptInputActionIcon(tool.toolName)}
                                />
                                <span className="min-w-0 shrink truncate">
                                  {tool.title}
                                </span>
                                <span
                                  className={cn(
                                    "ml-auto min-w-0 max-w-[96px] truncate text-right text-muted-foreground",
                                    toolChanged && "text-primary",
                                  )}
                                >
                                  {summary}
                                </span>
                              </span>
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="w-80 p-3">
                              <div className="space-y-3">
                                <div className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5">
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-foreground">
                                      {t("composer.enableTool")}
                                    </div>
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {tool.description}
                                    </div>
                                  </div>
                                  <Switch
                                    checked={toolEnabled}
                                    onCheckedChange={(checked) =>
                                      updateCapabilityToolEnabled(
                                        tool,
                                        Boolean(checked),
                                      )
                                    }
                                    size="sm"
                                  />
                                </div>
                                {toolOptions.length > 0 ? (
                                  <div
                                    className={cn(
                                      "space-y-2",
                                      !toolEnabled && "opacity-60",
                                    )}
                                  >
                                    {toolOptions.map((option) => {
                                      const value = getCapabilityOptionValue(
                                        tool,
                                        option,
                                      );
                                      const values =
                                        getComposerOptionValues(option);
                                      const optionChanged =
                                        overrides[option.id] !== undefined;
                                      const valueLabel =
                                        capabilityOptionValueLabel(
                                          option,
                                          value,
                                          t,
                                        );
                                      if (option.valueType === "boolean") {
                                        return (
                                          <div
                                            className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                            key={option.id}
                                            title={option.description}
                                          >
                                            <div className="flex min-w-0 items-center gap-1.5">
                                              <span
                                                className={cn(
                                                  "min-w-0 truncate text-xs font-medium text-foreground",
                                                  optionChanged &&
                                                    "text-primary",
                                                )}
                                              >
                                                {option.title}
                                              </span>
                                              {optionChanged ? (
                                                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                                              ) : null}
                                            </div>
                                            <Switch
                                              checked={value === true}
                                              disabled={!toolEnabled}
                                              onCheckedChange={(checked) =>
                                                updateCapabilityOption(
                                                  tool,
                                                  option,
                                                  Boolean(checked),
                                                )
                                              }
                                              size="sm"
                                            />
                                          </div>
                                        );
                                      }
                                      if (values.length === 0) {
                                        return (
                                          <div
                                            className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                            key={option.id}
                                            title={option.description}
                                          >
                                            <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
                                              {option.title}
                                            </span>
                                            <span className="shrink-0 text-[11px] text-muted-foreground">
                                              {t("composer.unavailable")}
                                            </span>
                                          </div>
                                        );
                                      }
                                      const selectedValueKey = values
                                        .map((candidate) =>
                                          capabilityOptionValueKey(
                                            candidate.value,
                                          ),
                                        )
                                        .includes(
                                          capabilityOptionValueKey(value),
                                        )
                                        ? capabilityOptionValueKey(value)
                                        : undefined;
                                      return (
                                        <div
                                          className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                          key={option.id}
                                          title={option.description}
                                        >
                                          <div className="flex min-w-0 items-center gap-1.5">
                                            <span
                                              className={cn(
                                                "min-w-0 truncate text-xs font-medium text-foreground",
                                                optionChanged && "text-primary",
                                              )}
                                            >
                                              {option.title}
                                            </span>
                                            {optionChanged ? (
                                              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                                            ) : null}
                                          </div>
                                          <Select
                                            disabled={!toolEnabled}
                                            onValueChange={(nextValue) => {
                                              const selected = values.find(
                                                (candidate) =>
                                                  capabilityOptionValueKey(
                                                    candidate.value,
                                                  ) === nextValue,
                                              );
                                              if (!selected) {
                                                return;
                                              }
                                              updateCapabilityOption(
                                                tool,
                                                option,
                                                selected.value,
                                              );
                                            }}
                                            value={selectedValueKey}
                                          >
                                            <SelectTrigger
                                              className={cn(
                                                "h-7 w-[116px] rounded-md text-xs",
                                                optionChanged &&
                                                  "border-primary/50 text-primary",
                                              )}
                                              size="sm"
                                            >
                                              <SelectValue
                                                placeholder={valueLabel}
                                              />
                                            </SelectTrigger>
                                            <SelectContent className="max-h-64">
                                              {values.map((candidate) => (
                                                <SelectItem
                                                  className="text-xs"
                                                  key={capabilityOptionValueKey(
                                                    candidate.value,
                                                  )}
                                                  value={capabilityOptionValueKey(
                                                    candidate.value,
                                                  )}
                                                >
                                                  {candidate.label ??
                                                    String(candidate.value)}
                                                </SelectItem>
                                              ))}
                                            </SelectContent>
                                          </Select>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="rounded-lg bg-muted/40 px-2 py-2 text-[11px] text-muted-foreground">
                                    {t("composer.noConfigurableOptions")}
                                  </div>
                                )}
                                <div className="flex items-center justify-between border-border/60 border-t pt-2">
                                  <span className="truncate text-[11px] text-muted-foreground">
                                    {summary}
                                  </span>
                                  <button
                                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    onClick={() => {
                                      resetCapabilityToolEnabled(tool);
                                      resetCapabilityToolOptions(tool);
                                    }}
                                    type="button"
                                  >
                                    <RotateCcw className="size-3" />
                                    {t("composer.reset")}
                                  </button>
                                </div>
                              </div>
                            </DropdownMenuSubContent>
                          </DropdownMenuSub>
                          <DropdownMenuSeparator />
                        </Fragment>
                      );
                    })}
                    {builtinSkillsWithOptions.length > 0 ? (
                      <>
                        {builtinSkillsWithOptions.map((skill) => {
                          const options = skill.options ?? [];
                          const overrides =
                            skillOptionOverrides[skill.id] ?? {};
                          const changedCount = Object.values(overrides).filter(
                            (value) => value !== undefined,
                          ).length;
                          const skillEnabled = effectiveSelectedSkillIdSet.has(
                            skill.id,
                          );
                          const skillUnavailable = !isSkillViable(
                            skill,
                            disabledToolNameSet,
                          );
                          const summary = !skillEnabled
                            ? t("composer.off")
                            : changedCount > 0
                              ? t("composer.changed", { count: changedCount })
                              : t("composer.default");
                          const skillChanged = changedCount > 0;
                          const skillCommandIcon =
                            capabilitySkillCommandBySkillId.get(skill.id);
                          return (
                            <Fragment key={skill.id}>
                              <DropdownMenuSub>
                                <DropdownMenuSubTrigger className="h-9 min-w-0 overflow-hidden rounded-lg px-2 text-xs whitespace-nowrap">
                                  <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                    <PromptCommandIcon
                                      className={cn(
                                        "size-3.5 shrink-0 text-muted-foreground",
                                        skillEnabled && "text-primary",
                                      )}
                                      fallbackIconName="skill"
                                      {...getCapabilityCommandIcon(
                                        skillCommandIcon,
                                      )}
                                    />
                                    <span
                                      className={cn(
                                        "min-w-0 shrink truncate",
                                        skillUnavailable &&
                                          "text-muted-foreground",
                                      )}
                                    >
                                      {skill.displayName}
                                    </span>
                                    <span
                                      className={cn(
                                        "ml-auto min-w-0 max-w-[96px] truncate text-right text-muted-foreground",
                                        skillChanged && "text-primary",
                                      )}
                                    >
                                      {summary}
                                    </span>
                                  </span>
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent className="w-80 p-3">
                                  <div className="space-y-3">
                                    <div className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5">
                                      <div className="min-w-0">
                                        <div className="text-xs font-medium text-foreground">
                                          {t("composer.enableSkill")}
                                        </div>
                                        <div className="truncate text-[11px] text-muted-foreground">
                                          {skill.description}
                                        </div>
                                      </div>
                                      <Switch
                                        checked={skillEnabled}
                                        disabled={
                                          !onSkillSelectionChange ||
                                          skillUnavailable
                                        }
                                        onCheckedChange={(checked) =>
                                          updateSkillSelected(
                                            skill,
                                            Boolean(checked),
                                          )
                                        }
                                        size="sm"
                                      />
                                    </div>
                                    <div
                                      className={cn(
                                        "space-y-2",
                                        (!skillEnabled || skillUnavailable) &&
                                          "opacity-60",
                                      )}
                                    >
                                      {options.map((option) => {
                                        const value = getSkillOptionValue(
                                          skill,
                                          option,
                                        );
                                        const values =
                                          getComposerOptionValues(option);
                                        const optionChanged =
                                          overrides[option.id] !== undefined;
                                        const valueLabel =
                                          capabilityOptionValueLabel(
                                            option,
                                            value,
                                            t,
                                          );
                                        const disabled =
                                          !skillEnabled || skillUnavailable;
                                        if (option.valueType === "boolean") {
                                          return (
                                            <div
                                              className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                              key={option.id}
                                              title={option.description}
                                            >
                                              <div className="flex min-w-0 items-center gap-1.5">
                                                <span
                                                  className={cn(
                                                    "min-w-0 truncate text-xs font-medium text-foreground",
                                                    optionChanged &&
                                                      "text-primary",
                                                  )}
                                                >
                                                  {option.title}
                                                </span>
                                                {optionChanged ? (
                                                  <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                                                ) : null}
                                              </div>
                                              <Switch
                                                checked={value === true}
                                                disabled={disabled}
                                                onCheckedChange={(checked) =>
                                                  updateSkillOption(
                                                    skill,
                                                    option,
                                                    Boolean(checked),
                                                  )
                                                }
                                                size="sm"
                                              />
                                            </div>
                                          );
                                        }
                                        if (values.length === 0) {
                                          return (
                                            <div
                                              className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                              key={option.id}
                                              title={option.description}
                                            >
                                              <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
                                                {option.title}
                                              </span>
                                              <span className="shrink-0 text-[11px] text-muted-foreground">
                                                {t("composer.unavailable")}
                                              </span>
                                            </div>
                                          );
                                        }
                                        const selectedValueKey = values
                                          .map((candidate) =>
                                            capabilityOptionValueKey(
                                              candidate.value,
                                            ),
                                          )
                                          .includes(
                                            capabilityOptionValueKey(value),
                                          )
                                          ? capabilityOptionValueKey(value)
                                          : undefined;
                                        return (
                                          <div
                                            className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2 py-1.5"
                                            key={option.id}
                                            title={option.description}
                                          >
                                            <div className="flex min-w-0 items-center gap-1.5">
                                              <span
                                                className={cn(
                                                  "min-w-0 truncate text-xs font-medium text-foreground",
                                                  optionChanged &&
                                                    "text-primary",
                                                )}
                                              >
                                                {option.title}
                                              </span>
                                              {optionChanged ? (
                                                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                                              ) : null}
                                            </div>
                                            <Select
                                              disabled={disabled}
                                              onValueChange={(nextValue) => {
                                                const selected = values.find(
                                                  (candidate) =>
                                                    capabilityOptionValueKey(
                                                      candidate.value,
                                                    ) === nextValue,
                                                );
                                                if (!selected) {
                                                  return;
                                                }
                                                updateSkillOption(
                                                  skill,
                                                  option,
                                                  selected.value,
                                                );
                                              }}
                                              value={selectedValueKey}
                                            >
                                              <SelectTrigger
                                                className={cn(
                                                  "h-7 w-[116px] rounded-md text-xs",
                                                  optionChanged &&
                                                    "border-primary/50 text-primary",
                                                )}
                                                size="sm"
                                              >
                                                <SelectValue
                                                  placeholder={valueLabel}
                                                />
                                              </SelectTrigger>
                                              <SelectContent className="max-h-64">
                                                {values.map((candidate) => (
                                                  <SelectItem
                                                    className="text-xs"
                                                    key={capabilityOptionValueKey(
                                                      candidate.value,
                                                    )}
                                                    value={capabilityOptionValueKey(
                                                      candidate.value,
                                                    )}
                                                  >
                                                    {candidate.label ??
                                                      String(candidate.value)}
                                                  </SelectItem>
                                                ))}
                                              </SelectContent>
                                            </Select>
                                          </div>
                                        );
                                      })}
                                    </div>
                                    <div className="flex items-center justify-between border-border/60 border-t pt-2">
                                      <span className="truncate text-[11px] text-muted-foreground">
                                        {summary}
                                      </span>
                                      <button
                                        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                        onClick={() => resetSkillOptions(skill)}
                                        type="button"
                                      >
                                        <RotateCcw className="size-3" />
                                        {t("composer.reset")}
                                      </button>
                                    </div>
                                  </div>
                                </DropdownMenuSubContent>
                              </DropdownMenuSub>
                              <DropdownMenuSeparator />
                            </Fragment>
                          );
                        })}
                      </>
                    ) : null}
                    {supportsThinking && supportedThinkingEfforts.length > 0 ? (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="h-9 min-w-0 overflow-hidden rounded-lg px-2 text-xs whitespace-nowrap">
                          <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                            <Brain className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="shrink-0">
                              {t("composer.thinking")}
                            </span>
                            <span className="ml-auto min-w-0 max-w-[108px] truncate text-right text-muted-foreground">
                              {selectedThinkingValue === "off"
                                ? t("composer.off")
                                : selectedThinkingValue === "auto"
                                  ? t("composer.auto")
                                  : t(
                                      `composer.thinkingEffort.${selectedThinkingValue}`,
                                    )}
                            </span>
                          </span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-36 p-1">
                          <DropdownMenuRadioGroup
                            onValueChange={(value) => {
                              if (value === "off") {
                                updateThinkingSettings({
                                  ...(activeThinkingSettings ?? {
                                    mode: "auto" as const,
                                    effort: "medium" as const,
                                  }),
                                  mode: "off",
                                });
                                return;
                              }

                              if (value === "auto") {
                                updateThinkingSettings({
                                  ...(activeThinkingSettings ?? {
                                    mode: "auto" as const,
                                    effort: "medium" as const,
                                  }),
                                  mode: "auto",
                                });
                                return;
                              }

                              updateThinkingSettings({
                                mode: "effort",
                                effort: value as ThinkingEffort,
                              });
                            }}
                            value={selectedThinkingValue}
                          >
                            <DropdownMenuRadioItem
                              className="h-7 rounded-lg py-1.5 pr-7 pl-2 text-xs"
                              value="off"
                            >
                              {t("composer.off")}
                            </DropdownMenuRadioItem>
                            <DropdownMenuRadioItem
                              className="h-7 rounded-lg py-1.5 pr-7 pl-2 text-xs"
                              value="auto"
                            >
                              {t("composer.auto")}
                            </DropdownMenuRadioItem>
                            {supportedThinkingEfforts.map((option) => (
                              <DropdownMenuRadioItem
                                className="h-7 rounded-lg py-1.5 pr-7 pl-2 text-xs"
                                key={option.value}
                                value={option.value}
                              >
                                {t(`composer.thinkingEffort.${option.value}`)}
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ) : (
                      <DropdownMenuItem
                        className="h-9 rounded-lg px-2 text-xs"
                        disabled
                      >
                        {supportsThinking
                          ? t("composer.thinkingEffortUnavailable")
                          : t("composer.noReasoningOptions")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>

                <PromptInputButton
                  aria-pressed={searchEnabled}
                  className={
                    searchEnabled
                      ? cn("rounded-full", TOOL_ON_CLASS)
                      : "rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                  }
                  onClick={() => onSearchEnabledChange?.(!searchEnabled)}
                  size="icon-sm"
                  tooltip={{ content: t("composer.webAccess"), shortcut: "S" }}
                  type="button"
                  variant={searchEnabled ? "secondary" : "ghost"}
                >
                  <Globe className="size-4" />
                  <span className="sr-only">{t("composer.webAccess")}</span>
                </PromptInputButton>

                {supportsThinking ? (
                  <button
                    aria-label={
                      thinkingEnabled
                        ? t("composer.disableThinking")
                        : t("composer.enableThinking")
                    }
                    aria-pressed={thinkingEnabled}
                    className={cn(
                      "ml-1 inline-flex h-8 items-center justify-center overflow-hidden rounded-full text-xs font-medium select-none transition-all duration-200 ease-out",
                      thinkingEnabled
                        ? cn(
                            "gap-1.5 px-2.5 @max-[26rem]:w-8 @max-[26rem]:gap-0 @max-[26rem]:px-0",
                            TOOL_ON_CLASS,
                          )
                        : "w-8 border border-transparent bg-transparent px-0 text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                    onClick={toggleThinking}
                    title={
                      thinkingEnabled
                        ? t("composer.disableThinking")
                        : t("composer.enableThinking")
                    }
                    type="button"
                  >
                    <Brain
                      className={cn(
                        "size-4 shrink-0 transition-transform duration-300 ease-out",
                        thinkingEnabled
                          ? "rotate-180 scale-110"
                          : "rotate-0 scale-100",
                      )}
                    />
                    <span
                      className={cn(
                        "overflow-hidden whitespace-nowrap transition-all duration-200 ease-out @max-[26rem]:hidden",
                        thinkingEnabled
                          ? "max-w-20 opacity-100"
                          : "max-w-0 opacity-0",
                      )}
                    >
                      {t("composer.thinking")}
                    </span>
                  </button>
                ) : null}
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                {isEditing && onCancelEditing ? (
                  <PromptInputButton
                    className="size-7 rounded-full bg-muted/60 text-red-500/90 ring-1 ring-border/55 transition-colors hover:bg-muted/80 hover:text-red-500"
                    onClick={onCancelEditing}
                    size="icon-sm"
                    tooltip={t("composer.cancelEdit")}
                    type="button"
                    variant="ghost"
                  >
                    <X className="size-3.5" />
                    <span className="sr-only">
                      {t("composer.cancelEditSr")}
                    </span>
                  </PromptInputButton>
                ) : null}

                <span className="contents @max-[26rem]:hidden">
                  <ComposerAddImageButton />
                  {webPagesKey ? <ComposerCaptureButtons /> : null}
                </span>

                {dictationWorkspaceId ? (
                  <ComposerDictationSlot
                    controlRef={dictationControlRef}
                    workspaceId={dictationWorkspaceId}
                  />
                ) : null}

                <div>
                  {(onStopStreaming || stopPending) &&
                  (draftText ?? "").trim().length === 0 &&
                  !hasWebPages ? (
                    // Stop stays in the submit slot (unmoved) but only while the
                    // composer is empty during our own run. The moment there is
                    // text to send, this becomes the Send button so a follow-up
                    // can be queued without touching the running response.
                    // A pending Stop (run not known yet) is disabled and inert.
                    <PromptInputSubmit
                      className="size-9 shrink-0 rounded-full px-0 shadow-xs"
                      disabled={isStopping || stopPending}
                      onStop={
                        isStopping || stopPending ? undefined : onStopStreaming
                      }
                      status={isStopping ? "submitted" : "streaming"}
                      title={
                        isStopping ? t("composer.stopping") : t("composer.stop")
                      }
                      type="button"
                    />
                  ) : (
                    <PromptInputSubmit
                      aria-disabled={submitDisabled || undefined}
                      className="size-9 shrink-0 rounded-full px-0 shadow-xs"
                      onClick={
                        submitDisabled
                          ? (event) => {
                              event.preventDefault();
                            }
                          : undefined
                      }
                      tabIndex={submitDisabled ? -1 : undefined}
                      type={submitDisabled ? "button" : "submit"}
                    >
                      <ArrowUp className="size-4" />
                      <span className="sr-only">{t("composer.send")}</span>
                    </PromptInputSubmit>
                  )}
                </div>
              </div>
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </PromptInputProvider>
    </div>
  );
}

function ComposerAttachmentsHeader({
  onRemoveSource,
  onSaveWebPage,
  selectedSources,
  webPagesKey,
}: {
  onRemoveSource?: (id: string) => void;
  onSaveWebPage?: (page: PendingWebPage) => void;
  selectedSources: SourceItem[];
  webPagesKey?: string;
}) {
  const webPages = usePendingWebPages(webPagesKey);
  const t = useTranslations("dashboardChatCanvas");
  const attachments = usePromptInputAttachments();
  const images = attachments.files.filter((file) =>
    file.mediaType?.startsWith("image/"),
  );
  const [showAllImages, setShowAllImages] = useState(false);
  const visibleImages = images.length > 2 && !showAllImages ? [] : images;
  const showSourceCountOnly = selectedSources.length > 2;
  const visibleSources = showSourceCountOnly ? [] : selectedSources;

  if (
    selectedSources.length === 0 &&
    images.length === 0 &&
    webPages.length === 0
  ) {
    return null;
  }

  return (
    <PromptInputHeader
      data-composer-attachments
      className="min-w-0 items-start"
    >
      <Attachments
        className="max-h-20 max-w-full overflow-y-auto gap-2 pt-0.5"
        variant="inline"
      >
        {showSourceCountOnly ? (
          <Attachment
            className="rounded-2xl bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground"
            data={{
              id: "source-count",
              mediaType: "text/plain",
              sourceId: "source-count",
              title: t("composer.selectedSources", {
                count: selectedSources.length,
              }),
              type: "source-document",
            }}
          >
            {t("composer.selectedSources", { count: selectedSources.length })}
          </Attachment>
        ) : (
          visibleSources.map((source) => (
            <Attachment
              className="rounded-2xl bg-muted/55 px-3.5 py-2 shadow-[inset_0_0_0_1px_hsl(var(--border)/0.45)]"
              data={toAttachmentData(source)}
              key={source.id}
              onRemove={() => onRemoveSource?.(source.id)}
            >
              <AttachmentPreview
                className="text-foreground/75"
                fallbackIcon={<SourceIcon className="size-4" source={source} />}
              />
              <AttachmentInfo className="max-w-[220px] text-[13px] font-medium" />
              <AttachmentRemove
                className="text-foreground/55 hover:bg-background/60"
                label={t("composer.remove", { name: source.title })}
              />
            </Attachment>
          ))
        )}
        {images.length > 2 ? (
          <button
            type="button"
            className="rounded-lg bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
            aria-expanded={showAllImages}
            onClick={() => setShowAllImages((value) => !value)}
          >
            {t("composer.imagesCount", { count: images.length })} ·{" "}
            {showAllImages ? t("composer.collapse") : t("composer.show")}
          </button>
        ) : null}
        {visibleImages.map((file) => (
          <ComposerImageAttachment
            attachment={file}
            key={file.id}
            onRemove={() => attachments.remove(file.id)}
          />
        ))}
      </Attachments>
      {webPagesKey ? (
        <ComposerWebPageCards
          onSaveAsSource={onSaveWebPage}
          webPagesKey={webPagesKey}
        />
      ) : null}
    </PromptInputHeader>
  );
}

function ComposerImageAttachment({
  attachment,
  onRemove,
}: {
  attachment: ReturnType<typeof usePromptInputAttachments>["files"][number];
  onRemove: () => void;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const label = getAttachmentLabel(attachment);

  return (
    <AttachmentHoverCard>
      <AttachmentHoverCardTrigger asChild>
        <div className="w-fit">
          <Attachment
            className="rounded-2xl bg-muted/55 px-2.5 py-2 shadow-[inset_0_0_0_1px_hsl(var(--border)/0.45)]"
            data={attachment}
            onRemove={onRemove}
          >
            <div className="relative size-5 shrink-0">
              <div className="absolute inset-0 transition-opacity group-hover:opacity-0">
                <AttachmentPreview />
              </div>
              <AttachmentRemove
                className="absolute inset-0 text-foreground/55 hover:bg-background/60"
                label={t("composer.remove", { name: label })}
              />
            </div>
            <AttachmentInfo className="max-w-[180px] text-[13px] font-medium" />
          </Attachment>
        </div>
      </AttachmentHoverCardTrigger>
      <AttachmentHoverCardContent
        data-composer-image-preview
        className="pointer-events-none max-w-[calc(100vw-2rem)]"
        side="top"
      >
        <div className="space-y-3">
          {attachment.url ? (
            <div className="flex max-h-[min(240px,40svh)] w-56 max-w-full items-center justify-center overflow-hidden rounded-md border bg-muted/30">
              <RawImage
                alt={label}
                className="h-auto max-h-[min(240px,40svh)] w-auto max-w-full object-contain"
                height={384}
                src={attachment.url}
                width={320}
              />
            </div>
          ) : null}
          <div className="space-y-1 px-0.5">
            <h4
              className="line-clamp-3 break-words text-sm font-semibold leading-5 [overflow-wrap:anywhere]"
              title={label}
            >
              {label}
            </h4>
            {attachment.mediaType ? (
              <p className="font-mono text-muted-foreground text-xs">
                {attachment.mediaType}
              </p>
            ) : null}
          </div>
        </div>
      </AttachmentHoverCardContent>
    </AttachmentHoverCard>
  );
}

type DictationControl = { active: boolean; stop: () => Promise<void> };

/**
 * Owns the dictation hook inside the PromptInputProvider (so it can reach the
 * prompt controller), renders the microphone button, and publishes the live
 * control up to the composer through `controlRef` so onSubmit and onKeyDown can
 * read it.
 */
function ComposerDictationSlot({
  controlRef,
  workspaceId,
}: {
  controlRef: MutableRefObject<DictationControl>;
  workspaceId: string | null;
}) {
  const dictation = useDictation({ workspaceId });
  controlRef.current = { active: dictation.active, stop: dictation.stop };
  return <ComposerDictationButton dictation={dictation} />;
}

function ComposerAddImageButton({ disabled }: { disabled?: boolean }) {
  const t = useTranslations("dashboardChatCanvas");
  const attachments = usePromptInputAttachments();

  return (
    <PromptInputButton
      aria-disabled={disabled || undefined}
      className={cn(
        "size-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground",
        disabled && "pointer-events-none opacity-50",
      )}
      onClick={() => {
        if (!disabled) {
          attachments.openFileDialog();
        }
      }}
      size="icon-sm"
      tooltip={t("composer.addImage")}
      type="button"
      variant="ghost"
    >
      <ImageIcon className="size-4" />
      <span className="sr-only">{t("composer.addImage")}</span>
    </PromptInputButton>
  );
}

function DraftMirror({
  draftKey,
  paused,
}: {
  draftKey: string;
  paused: boolean;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const { textInput, attachments } = usePromptInputController();
  const [status, setStatus] = useState("saved");
  useLayoutEffect(
    () =>
      registerChatDraftFlusher(async () => {
        if (paused) throw new Error("A draft submission is still in progress.");
        await writeChatDraft(draftKey, textInput.value, attachments.files);
      }),
    [draftKey, paused, textInput.value, attachments.files],
  );
  useEffect(() => {
    if (paused) return;
    let live = true;
    setStatus("saving");
    void writeChatDraft(draftKey, textInput.value, attachments.files).then(
      () => {
        if (live) setStatus("saved");
      },
      (error) => {
        if (live) {
          setStatus("error");
          toast.error(
            error instanceof Error
              ? error.message
              : t("composer.draftSaveFailedNoRefresh"),
          );
        }
      },
    );
    return () => {
      live = false;
    };
  }, [draftKey, paused, textInput.value, attachments.files, t]);
  return <span hidden data-draft-status={status} />;
}
function PersistentComposer(
  props: import("react").ComponentProps<typeof ComposerBody> & {
    draftKey: string;
  },
) {
  const t = useTranslations("dashboardChatCanvas");
  const [loaded, setLoaded] = useState<{
    key: string;
    draft: ChatDraft | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);
  const loadKey = `${props.draftKey}:${props.inputKey ?? 0}:${retry}`;
  useEffect(() => {
    let active = true;
    setError(null);
    void readChatDraft(props.draftKey).then(
      (draft) => {
        if (active) {
          setLoaded({ key: loadKey, draft });
          setPaused(false);
        }
      },
      (e) => {
        if (active)
          setError(
            e instanceof Error ? e.message : t("composer.draftRestoreFailed"),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [props.draftKey, loadKey, t]);
  const files = useMemo(
    () =>
      loaded?.draft?.files.map((file) => ({
        id: file.id,
        type: "file" as const,
        filename: file.filename,
        mediaType: file.mediaType,
        url: URL.createObjectURL(file.blob),
      })) ?? [],
    [loaded],
  );
  useEffect(
    () => () => {
      files.forEach((file) => URL.revokeObjectURL(file.url));
    },
    [files],
  );
  if (error)
    return (
      <div role="alert" className="space-y-2 text-sm text-destructive">
        {error}
        <button
          type="button"
          className="ml-2 underline"
          onClick={() => setRetry((value) => value + 1)}
        >
          {t("composer.retry")}
        </button>
      </div>
    );
  if (loaded?.key !== loadKey)
    return (
      <div className="min-h-24 text-sm text-muted-foreground">
        {t("composer.restoringDraft")}
      </div>
    );
  return (
    <ComposerBody
      {...props}
      key={`${props.draftKey}:${props.inputKey ?? 0}:${retry}`}
      draftPaused={paused}
      initialInput={props.initialInput ?? loaded.draft?.text ?? ""}
      initialAttachments={files}
      onSubmit={(...args) => {
        setPaused(true);
        void writeChatDraft(
          props.draftKey,
          args[4] ?? args[0].text,
          args[0].files,
        ).catch((e) =>
          toast.error(
            e instanceof Error ? e.message : t("composer.draftSaveFailed"),
          ),
        );
        props.onSubmit?.(...args);
      }}
    />
  );
}
export function Composer(
  props: import("react").ComponentProps<typeof ComposerBody>,
) {
  return props.draftKey ? (
    <PersistentComposer {...props} draftKey={props.draftKey} />
  ) : (
    <ComposerBody {...props} />
  );
}
