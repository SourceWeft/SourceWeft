import { createThreadAgent } from "..";
import { createFileReader } from "../file-reader";
import type { AgentCitationRegistry } from "../citation-registry";
import { createFileDocumentTools } from "../file-document-tools";
import { workingFilesService } from "../../../working-files";
import { createViewImageTool, FileImageContext } from "../file-images";
import { assertThreadSourceSelection } from "../../source-selection-service";
import type { ContentBillingPort } from "../../../content/billing-port";
import type { LlmExecutionConfig } from "../../../content/model-gateway-audit";
import type { PreparedThreadTurn } from "../..";
import type { RunCancellationGate } from "../../run-cancellation";
import { SelectedSkillsBackend } from "../../../skills/backend";
import {
  buildSkillAgentTools,
  createSkillToolInterruptConfigs,
} from "../../../skills/agent-tools";
import {
  buildConnectorActionToolset,
  type ConnectorActionToolContext,
} from "../../../connectors/agent-tools";
import type {
  ConnectorActionApprovalCursor,
  ConnectorActionExecutionCursor,
} from "../../../connectors/agent-tool-idempotency";
import { buildConnectorActionApprovalScope } from "../../../connectors/agent-tool-idempotency";
import type { SandboxActionExecutionCursor } from "./hitl-handler";
import { mcpService } from "../../../mcp";
import {
  createMemoryAgentTools,
  evaluateMemoryEligibility,
  loadRuntimeMemories,
} from "../../../memory";
import { userSettingsService } from "../../../user-settings";
import { createChatHistoryAgentTools } from "../chat-history-tools";
import { browserTurnId, createBrowserAgentTools } from "../browser/tools";
import {
  browserConnectorWriteToolNames,
  browserMemoryMutationToolNames,
  browserOutwardInterruptConfigs,
  browserOutwardToolNames,
  browserPersistentWriteToolNames,
  markBrowserUsed,
  resolveBrowserTurn,
  type BrowserTurn,
} from "../../../browser/turn";
import {
  CURRENT_PAGE_TOOL_WANTS,
  markPageReadBeforeResume,
  pageReadEligibility,
  type PageReadEligibility,
} from "../../../on-screen-context/eligibility";
import { createReadCurrentPageTool } from "../../../on-screen-context/tool";
import {
  READ_CURRENT_PAGE_TOOL_NAME,
  type OnScreenSidePanel,
} from "@sourceweft/contracts/on-screen";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { TraceContext } from "../../../llm-observability";
import { logger } from "../../../../shared/logger";
import type { BillingScope } from "../../../../shared/model-gateway/billing/scope";
import { DatabaseKnowledgeBackend } from "../database-fs-backend";
import {
  listVirtualFsSources,
  type VirtualFsSource,
} from "../database-vfs-store";
import {
  createDefaultFilesystemMounts,
  createSandboxFilesystemMount,
  filesystemPermissionsForMounts,
} from "../filesystem-capabilities";
import { MountedAgentFilesystemBackend } from "@sourceweft/builtin-vfs";
import type {
  OnScreenPromptInput,
  OnScreenSidePanelContext,
} from "@sourceweft/on-screen-context";
import {
  CompositeBackend,
  StateBackend,
  type BackendProtocolV2,
  type SandboxBackendProtocolV2,
  type SkillMetadata,
} from "deepagents";
import {
  createCapabilityAgentToolsForTurn,
  type AgentTurnTool,
} from "../capability-agent-tools";
import {
  AGENT_TOOL_NAMES,
  getAgentToolDefinition,
} from "@sourceweft/agent-tool-registry";
import { WorkingFilesBackend } from "../working-files-backend";
import { agentSandboxService } from "../sandbox-service/service";
import { skillActivatesTool } from "../../turn/tool-selection";
import { listArtifactSummaryRecords } from "../../../artifacts/repository";
import type { AgentSandboxRuntimeForTurn } from "@sourceweft/builtin-tool-sandbox";
import { TurnSkillSandboxAssets } from "../../../skills/sandbox-assets";
import type { EnabledSkillDescriptor } from "../../../skills/types";
import {
  createSkillRunObserver,
  type SkillRunObserver,
} from "../../../skills/market/run-stats";
import { buildRequiredSandboxRuntimeAssetPlans } from "../../../../shared/sandbox-assets/plans";
import { createSourceWeftSubagentMiddlewareStack } from "../middleware";
import { createGeneralPurposeSubagent } from "../subagents/general-purpose";
import { createExploreSubagent } from "../subagents/explore";
import { createPlanSubagent } from "../subagents/plan";
import { filterToolsForPersona } from "../personas";
import { buildAgentRuntimeContext } from "../prompts/agent-runtime-context";
import type { ArtifactToolRuntimePromptProvider } from "../prompts/tool-prompt-provider";
import { commandExecutionPolicyFor } from "./command-success";
import type { AgentRunnableConfig } from "./checkpoint";
import { resolveAgentBaseConfig } from "./checkpoint";
import {
  carryAgentStepBudgetIntoRefresh,
  type RefreshBudgetAgent,
} from "./refresh-step-budget";
import type { TurnRuntime } from "./turn-runtime";
import {
  DrivePathCompositeBackend,
  PrefixedBackendAdapter,
} from "../composite-backend-adapter";
import { isDrivePath, withUpperCaseDrive } from "../permission-paths";
import {
  filterAllowedTools,
  filterCommandPolicyTools,
  filterInheritableAgentTools,
  getToolPermission,
  isToolDenied,
  resolveSourceUserMessageId,
  shouldBindAgentTool,
} from "./tool-utils";
import {
  INTERPRETER_MAX_TOOL_NAMES,
  type InterpreterReadToolName,
} from "@sourceweft/agent-interpreter";
import { createInterpreterMiddlewareForTurn } from "../interpreter";
import {
  SCHEDULED_RUN_PROMPT,
  UNATTENDED_FILESYSTEM_PERMISSIONS,
  filterToolsForUnattendedRun,
  unattendedFilesystemMiddleware,
} from "../unattended-policy";
import {
  currentSourceWeftToolCallId,
  currentSourceWeftToolInvocationSignal,
} from "../middleware";
import { ContentError } from "../../../content/errors";
import {
  createOriginToolExclusionMiddleware,
  getOriginTurnProvider,
  type OriginTurnContext,
  type OriginTurnProvider,
} from "../origin-providers";
import { isHostOwnedThreadOrigin } from "../../thread/host-owned";

const MAX_RUNTIME_SOURCE_REFERENCES = 50;

/**
 * The provider a host registered for this conversation's origin, if any. A
 * host-owned conversation without one means the host is not wired into this
 * worker; its turn fails instead of running without the host's tools and
 * instructions.
 */
function originTurnProviderFor(
  prepared: PreparedThreadTurn,
): OriginTurnProvider | undefined {
  const provider = getOriginTurnProvider(prepared.thread.origin);
  if (!provider && isHostOwnedThreadOrigin(prepared.thread.origin)) {
    throw new Error(
      `No origin turn provider is registered for '${prepared.thread.origin}' conversations.`,
    );
  }
  return provider;
}

/** Whether this turn's tools are the origin provider's only (a Router). */
/**
 * The selected MCP servers this turn runs without. A replace-tools turn binds
 * no MCP tools at all, so it has none to report.
 */
export function unavailableMcpInstallsForTurn(
  prepared: PreparedThreadTurn,
  toolCollection: Pick<ToolCollection, "mcpToolRuntime">,
) {
  return turnToolsReplacedByOrigin(prepared)
    ? []
    : (toolCollection.mcpToolRuntime?.unavailableInstalls ?? []);
}

function turnToolsReplacedByOrigin(prepared: PreparedThreadTurn) {
  return originTurnProviderFor(prepared)?.replaceTools === true;
}

/**
 * This turn's browser facts (Issue #810), resolved once and shared by the
 * prompt and the tool assembly. On a resumed run that just read the page
 * beside the side panel, the chat is first marked as having used a browser, so
 * the outward-send gate applies to this very turn (Issue #793, design 5.5).
 */
export async function resolveBrowserTurnForPreparedTurn(
  prepared: PreparedThreadTurn,
): Promise<BrowserTurn> {
  await markPageReadBeforeResume({
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
    resume: prepared.toolApprovalResume,
  });
  return resolveBrowserTurn({
    userId: prepared.userId,
    thread: prepared.thread,
    unattended: prepared.unattended === true,
    replaceTools: turnToolsReplacedByOrigin(prepared),
  });
}

function chatProfileSupportsImageInput(prepared: PreparedThreadTurn): boolean {
  return (
    (prepared.chatProfile.configJson as Record<string, unknown> | null)
      ?.supportsImageInput === true
  );
}

/** The tool survives the same filters every bound tool goes through. */
function currentPageToolPassesTurnFilters(prepared: PreparedThreadTurn) {
  const probe = [{ name: READ_CURRENT_PAGE_TOOL_NAME }];
  return (
    filterToolsForPersona(
      prepared.persona ?? null,
      filterCommandPolicyTools(prepared, filterAllowedTools(prepared, probe)),
    ).length === 1
  );
}

/**
 * Whether `read_current_page` is actually bound this turn, and what it may ask
 * for. The prompt and the tool assembly both ask this, so the prompt never
 * offers a tool the model does not have.
 *
 * A resume binds what the paused generation recorded (its assistant message,
 * `currentPageRead`): the paused call must find its tool again, asking for the
 * same kinds, even if the model changed since. It is still bound only while the
 * chat qualifies now: a chat shared or made visible during the pause does not
 * get the page read.
 */
export function currentPageReadForTurn(
  prepared: PreparedThreadTurn,
  browserTurn: BrowserTurn,
): PageReadEligibility {
  const NOT_BOUND: PageReadEligibility = { bound: false, wants: [] };
  if (!currentPageToolPassesTurnFilters(prepared)) return NOT_BOUND;
  if (prepared.agentMode === "replay") {
    const recorded = prepared.recordedPageRead;
    return recorded?.bound && browserTurn.eligible && recorded.wants.length > 0
      ? { bound: true, wants: [...recorded.wants] }
      : NOT_BOUND;
  }
  const eligibility = pageReadEligibility({
    onScreen: prepared.onScreen ?? null,
    privateAttendedTopLevel: browserTurn.eligible,
    supportsImageInput: chatProfileSupportsImageInput(prepared),
  });
  const wants = eligibility.wants.filter((want) =>
    CURRENT_PAGE_TOOL_WANTS.has(want),
  );
  return eligibility.bound && wants.length > 0
    ? { bound: true, wants }
    : NOT_BOUND;
}

/**
 * `read_current_page` for the main agent, or nothing. `root_only` in the
 * registry keeps it off every sub-agent. Records the binding on the turn, for
 * the finalizer to store on the assistant message.
 */
export function currentPageReadToolsForTurn(
  prepared: PreparedThreadTurn,
  browserTurn: BrowserTurn,
) {
  const binding = currentPageReadForTurn(prepared, browserTurn);
  prepared.pageReadBinding = binding;
  if (!binding.bound) return [];
  return [
    createReadCurrentPageTool({
      owner: {
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        userId: prepared.userId,
      },
      wants: binding.wants,
      markUsed: () => markBrowserUsed(prepared.thread.id),
    }),
  ];
}

/**
 * The root agent's private-to-the-person tools, or none: the `memory_save` /
 * `memory_forget` memory tools and the `chat_search` / `chat_read` chat-history
 * tools. All four read or write data private to one person and apply only to
 * their own private, attended, top-level chat, so a single memory-eligibility
 * read gates them together: an ineligible turn (unattended, shared, host-owned,
 * memory off, …) is offered none. The caller skips this for a replace-tools
 * turn; eligibility declines every host-owned origin anyway. One eligibility
 * query per turn, not three. Every identity field is closed over here, never
 * taken from the model's arguments.
 */
export async function buildMemoryAgentToolsForTurn(input: {
  prepared: PreparedThreadTurn;
  llm?: LlmExecutionConfig;
}): Promise<StructuredToolInterface[]> {
  const { prepared, llm } = input;
  const eligibility = await evaluateMemoryEligibility({
    userId: prepared.userId,
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
    unattended: prepared.unattended === true,
  });
  if (!eligibility.ok) return [];
  // `memory.autoExtract` is now "the assistant may save memories on its own":
  // on (default) the model is told to save lasting preferences and facts
  // without being asked; off, only when the user asks in this turn.
  const { settings } = await userSettingsService.getUserSettings({
    userId: prepared.userId,
  });
  return [
    ...createMemoryAgentTools(
      {
        userId: prepared.userId,
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        sourceMessageId: resolveSourceUserMessageId(prepared),
        // The memory records whether it was written while the turn ran on the
        // user's own key, so BYOK provenance is never lost or downgraded.
        fromByok: llm?.executionMode === "BYOK",
      },
      { autoSave: settings.memory.autoExtract },
    ),
    // Searching and reading the caller's own earlier chats: same owner, same
    // workspace, same attended-private gate. The current chat is excluded.
    ...createChatHistoryAgentTools({
      userId: prepared.userId,
      teamId: prepared.workspace.organizationId,
      workspaceId: prepared.workspace.id,
      threadId: prepared.thread.id,
    }),
  ];
}

function originTurnContextFor(prepared: PreparedThreadTurn): OriginTurnContext {
  // A host-started turn always runs as a durable chat run; without one the
  // provider could not tie its tools to the run, so the turn does not start.
  if (!prepared.threadRunId) {
    throw new Error(
      `A turn in a '${prepared.thread.origin}' conversation needs its durable chat run id before its origin provider can equip it.`,
    );
  }
  return {
    workspaceId: prepared.workspace.id,
    teamId: prepared.workspace.organizationId,
    threadId: prepared.thread.id,
    runId: prepared.threadRunId,
    userId: prepared.userId,
    hostContext: { ...(prepared.hostContext ?? {}) },
  };
}

/**
 * The turn's tools with the origin provider's added. A provider tool may not
 * share a name with a tool the turn already has or with an approval gate:
 * either would silently shadow or drop one of them, so the turn fails.
 */
function withOriginTools<T extends { name: string }>(
  turnTools: readonly T[],
  originTools: readonly StructuredToolInterface[],
  reservedNames: ReadonlySet<string>,
): T[] {
  const taken = new Set([
    ...turnTools.map((tool) => tool.name),
    ...reservedNames,
  ]);
  for (const tool of originTools) {
    if (taken.has(tool.name)) {
      throw new Error(
        `Origin provider tool '${tool.name}' collides with a tool this turn already has.`,
      );
    }
    taken.add(tool.name);
  }
  return [...turnTools, ...(originTools as unknown as T[])];
}

// The sandbox backend's operation-claim key when approval is enabled (NOT an
// approval-correlation id): the resumed `execute` claims its run under the
// approved args-ref's stable id. One key per turn build, mirroring the prior
// single-scalar behavior.
function sandboxExecuteToolCallIdFromResume(
  resume: PreparedThreadTurn["toolApprovalResume"],
) {
  return resume?.sourceweft?.sandboxActions?.find(
    (action) => action.toolName === AGENT_TOOL_NAMES.execute,
  )?.toolCallId;
}

export interface FilesystemBackendInput {
  prepared: PreparedThreadTurn;
  runtime: TurnRuntime;
}

export interface FilesystemBackend {
  citationRegistry: AgentCitationRegistry;
  backend: MountedAgentFilesystemBackend;
  knowledgeBackend: DatabaseKnowledgeBackend;
  workingFilesBackend: WorkingFilesBackend;
  localFiles: boolean;
  filesystemMounts: ReturnType<typeof createDefaultFilesystemMounts>;
  skillsBackend: SelectedSkillsBackend;
  /**
   * The bundles this turn's sandbox should hold. Lives beside the /skills
   * mount because both are the turn's view of its skills and both grow when
   * `install_skill` runs: the mount makes the skill readable, this makes its
   * scripts stageable.
   */
  skillSandboxAssets: TurnSkillSandboxAssets;
}

export function buildFilesystemBackend(
  input: FilesystemBackendInput,
): FilesystemBackend {
  const { prepared, runtime } = input;

  const databaseBackend = new DatabaseKnowledgeBackend({
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    sourceIds: prepared.sourceIds,
    validateScope: () =>
      assertThreadSourceSelection({
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        userId: prepared.userId,
        revision: prepared.sourceSelectionRevision,
      }),
    citationRegistry: runtime.citationRegistry,
  });

  const workingFilesBackend = new WorkingFilesBackend({
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
    userId: prepared.userId,
    citationRegistry: runtime.citationRegistry,
  });

  // Always present, even with nothing enabled: `install_skill` mounts what it
  // installs into this backend so the skill is readable within the same turn.
  // The advertised mount list and the skills prompt section still follow what
  // the turn STARTED with, so a turn without skills keeps its prompt unchanged.
  const skillsBackend = new SelectedSkillsBackend(prepared.enabledSkills);

  const localFiles = prepared.thread.executionTarget?.kind === "local";
  const filesystemMounts = createDefaultFilesystemMounts({
    skillsEnabled: prepared.enabledSkills.length > 0,
  }).filter((mount) => !localFiles || mount.backendKind !== "workfiles");

  const backend = new MountedAgentFilesystemBackend({
    knowledge: databaseBackend,
    working: localFiles ? null : workingFilesBackend,
    skills: skillsBackend,
    mounts: filesystemMounts,
  });

  return {
    backend,
    citationRegistry: runtime.citationRegistry,
    knowledgeBackend: databaseBackend,
    workingFilesBackend,
    localFiles,
    filesystemMounts,
    skillsBackend,
    skillSandboxAssets: new TurnSkillSandboxAssets(),
  };
}

export function filesystemMountsForPrompt(input: {
  filesystemBackend: FilesystemBackend;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
}) {
  if (!input.sandboxRuntime) {
    return input.filesystemBackend.filesystemMounts;
  }
  const sandboxRoot =
    input.sandboxRuntime.pathPolicy.workspaceRoot ||
    input.sandboxRuntime.pathPolicy.defaultCwd ||
    "/workspace";
  return [
    ...input.filesystemBackend.filesystemMounts,
    {
      ...createSandboxFilesystemMount({ root: sandboxRoot }),
      ...(input.filesystemBackend.localFiles
        ? {
            label: "Files",
            citable: true,
            citationPolicy:
              "Use read_document, search_files or view_image for versioned File citations. These are references to task files, not Source Library evidence.",
            persisted: true,
            userVisible: true,
            threadScoped: false,
            purpose:
              "Physical files on the bound PC, shared by file tools and command execution. This directory is the only working-file store for this conversation.",
            writePolicy:
              "Write and edit files directly under this physical directory. No prepare or collect step is needed. External edits are visible on the next read.",
            pathPolicy:
              "Use real paths under this working directory. Files remain on this PC and are not automatically synchronized or published.",
          }
        : {}),
    },
  ];
}

export function buildAgentBackend(input: {
  filesystemBackend: FilesystemBackend;
  /** Test seam; production uses a LangGraph-context-aware StateBackend. */
  internalContextBackend?: BackendProtocolV2;
  executeToolCallId?: string | null;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  /** Sandbox run statistics of the skills a command runs (§17.5). */
  skillRuns?: SkillRunObserver | null;
}): BackendProtocolV2 {
  const {
    executeToolCallId,
    filesystemBackend,
    internalContextBackend = new StateBackend(),
    sandboxRuntime,
    skillRuns,
  } = input;
  const defaultBackend = sandboxRuntime
    ? new TurnScopedSandboxBackend(
        sandboxRuntime.backend,
        executeToolCallId,
        skillRuns,
      )
    : filesystemBackend.backend;
  const sandboxRoot = withUpperCaseDrive(
    sandboxRuntime
      ? sandboxRuntime.pathPolicy.workspaceRoot ||
          sandboxRuntime.pathPolicy.defaultCwd ||
          "/workspace"
      : "/",
  );

  // A Windows PC's working directory is a drive path; see
  // `DrivePathCompositeBackend` for why that needs its own composite.
  const Composite = isDrivePath(sandboxRoot)
    ? DrivePathCompositeBackend
    : CompositeBackend;
  return new Composite(defaultBackend, {
    // Deep Agents uses these paths to preserve context that no longer fits in
    // the model request. They must be backed by LangGraph state even when the
    // turn has no execution sandbox; the mounted SourceWeft VFS deliberately
    // permits writes only under /files.
    "/conversation_history/": new PrefixedBackendAdapter(
      "/conversation_history",
      internalContextBackend,
    ),
    "/large_tool_results/": new PrefixedBackendAdapter(
      "/large_tool_results",
      internalContextBackend,
    ),
    "/kb/": new PrefixedBackendAdapter(
      "/kb",
      filesystemBackend.knowledgeBackend,
    ),
    ...(!filesystemBackend.localFiles
      ? {
          "/files/": new PrefixedBackendAdapter(
            "/files",
            filesystemBackend.workingFilesBackend,
          ),
        }
      : {}),
    "/skills/": filesystemBackend.skillsBackend,
    ...(sandboxRuntime
      ? {
          "/": new PrefixedBackendAdapter("/", defaultBackend),
          ...(sandboxRoot === "/"
            ? {}
            : {
                [`${sandboxRoot.replace(/\/+$/g, "")}/`]:
                  new PrefixedBackendAdapter(sandboxRoot, defaultBackend),
              }),
        }
      : {}),
  });
}

class TurnScopedSandboxBackend implements SandboxBackendProtocolV2 {
  readonly id: string;

  constructor(
    private readonly backend: AgentSandboxRuntimeForTurn["backend"],
    private readonly fallbackToolCallId: string | null = null,
    private readonly skillRuns: SkillRunObserver | null = null,
  ) {
    this.id = backend.id;
  }

  ls(path: string) {
    return this.backend.ls(path, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  read(filePath: string, offset?: number, limit?: number) {
    return this.backend.read(filePath, offset, limit, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  readRaw(filePath: string) {
    return this.backend.readRaw(filePath, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  grep(
    pattern: string,
    path?: string | null,
    glob?: string | null,
    maxCount?: number | null,
  ) {
    return this.backend.grep(pattern, path, glob, maxCount, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  glob(pattern: string, path?: string) {
    return this.backend.glob(pattern, path, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  write(filePath: string, content: string) {
    return this.backend.write(filePath, content, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ) {
    return this.backend.edit(filePath, oldString, newString, replaceAll, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  uploadFiles(files: Array<[string, Uint8Array]>) {
    if (!this.backend.uploadFiles) {
      throw new Error("Backend does not support uploadFiles");
    }
    return this.backend.uploadFiles(files, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  downloadFiles(paths: string[]) {
    if (!this.backend.downloadFiles) {
      throw new Error("Backend does not support downloadFiles");
    }
    return this.backend.downloadFiles(paths, {
      signal: currentSourceWeftToolInvocationSignal(),
    });
  }

  async execute(command: string) {
    const startedAt = Date.now();
    const execution = this.backend.execute(command, {
      toolCallId: currentSourceWeftToolCallId() ?? this.fallbackToolCallId,
      signal: currentSourceWeftToolInvocationSignal(),
    });
    if (!this.skillRuns) {
      return execution;
    }
    // Observed after the fact and never awaited: the statistics cost the
    // command nothing and cannot change its result.
    try {
      const result = await execution;
      this.skillRuns.commandFinished({
        command,
        durationMs: Date.now() - startedAt,
        finished: { result },
      });
      return result;
    } catch (error) {
      this.skillRuns.commandFinished({
        command,
        durationMs: Date.now() - startedAt,
        finished: { error },
      });
      throw error;
    }
  }
}

export function skillMetadataForTurn(
  skills: PreparedThreadTurn["enabledSkills"],
): SkillMetadata[] {
  return skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    path: `/skills/${skill.name}/SKILL.md`,
    ...(skill.tools?.length ? { allowedTools: [...skill.tools] } : {}),
  }));
}

/**
 * Names of the skills the user invoked this turn (slash command or invocation
 * chip). Deep Agents pins each one: its SKILL.md body is added to the
 * conversation before the first model call, so the instructions arrive without
 * depending on the model to read the file. A skill that is only selected stays
 * available and is not pinned.
 */
export function pinnedSkillNamesForTurn(
  prepared: Pick<PreparedThreadTurn, "enabledSkills" | "invokedSkillIds">,
): string[] {
  const invoked = new Set(prepared.invokedSkillIds);
  return prepared.enabledSkills
    .filter((skill) => invoked.has(skill.workspaceSkillId))
    .map((skill) => skill.name);
}

export interface RuntimePromptContextInput {
  prepared: PreparedThreadTurn;
  toolCollection: ToolCollection;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  /** This turn's browser facts, resolved once per turn by the caller with
   * {@link resolveBrowserTurnForPreparedTurn} and shared with the assembly. */
  browserTurn: BrowserTurn;
}

export interface RuntimePromptContext {
  runtimePrompt: string;
  visibleSources: VirtualFsSource[];
  selectedSourcesOmitted: number;
}

/**
 * What the person has open, ready for the prompt. An open source gets the /kb
 * path the file tools list it under. The manifest has it only when the source
 * is selected and nothing was omitted (an omitted folder changes the path);
 * otherwise the tools' own full listing is read. A source in neither is
 * described without a path.
 */
export async function onScreenPromptInputForTurn(
  input: {
    prepared: PreparedThreadTurn;
    browserTurn: BrowserTurn;
    visibleSources: VirtualFsSource[];
    selectedSourcesOmitted: number;
  },
  // The on-screen evaluation (`scripts/eval-on-screen.ts`) lists fake sources.
  deps: { listVirtualFsSources: typeof listVirtualFsSources } = {
    listVirtualFsSources,
  },
): Promise<OnScreenPromptInput | null> {
  const { prepared } = input;
  if (!prepared.onScreen) return null;
  const { viewing, sidePanel } = prepared.onScreen;

  let path = viewing?.context.path;
  let outsideSelection = false;
  if (viewing?.sourceId) {
    const selected = prepared.sourceScope.effectiveSourceIds;
    const isSelected = selected.includes(viewing.sourceId);
    outsideSelection = selected.length > 0 && !isSelected;
    const listed =
      isSelected && input.selectedSourcesOmitted === 0
        ? input.visibleSources
        : await deps
            .listVirtualFsSources({
              teamId: prepared.workspace.organizationId,
              workspaceId: prepared.workspace.id,
              sourceIds: prepared.sourceIds,
            })
            .catch((error) => {
              logger.warn("Failed to find the open source's path", {
                kind: viewing.context.kind,
                errorName: error instanceof Error ? error.name : typeof error,
              });
              return [] as VirtualFsSource[];
            });
    const source = listed.find((item) => item.sourceId === viewing.sourceId);
    path = source?.filePath ?? source?.readmePath ?? undefined;
  }

  return {
    viewing: viewing
      ? {
          ...viewing.context,
          ...(path ? { path } : {}),
          ...(outsideSelection ? { outsideSelection } : {}),
        }
      : null,
    sidePanel: sidePanel
      ? sidePanelPromptContext(prepared, input.browserTurn, sidePanel)
      : null,
  };
}

function sidePanelPromptContext(
  prepared: PreparedThreadTurn,
  browserTurn: BrowserTurn,
  sidePanel: OnScreenSidePanel,
): OnScreenSidePanelContext {
  const pageRead = currentPageReadForTurn(prepared, browserTurn);
  // Already one line and at most 200 characters (`onScreenSchema`); the
  // prompt names it only while the tool is bound (design 5.8).
  const pageTitle = sidePanel.page?.title;
  return {
    // What the bound tool may ask for, never more than the model has.
    canRead: pageRead.wants,
    toolBound: pageRead.bound,
    browser: browserForSidePanel(browserTurn),
    ...(pageTitle ? { pageTitle } : {}),
  };
}

function browserForSidePanel({
  boundDeviceId,
  eligible,
}: BrowserTurn): OnScreenSidePanelContext["browser"] {
  if (boundDeviceId !== null) return "selected";
  return eligible ? "available" : "unavailable";
}

export async function buildRuntimePromptContext(
  input: RuntimePromptContextInput,
): Promise<RuntimePromptContext> {
  const { prepared, toolCollection, sandboxRuntime } = input;
  const originProvider = originTurnProviderFor(prepared);
  // A replace-tools origin binds none of the collection, so its prompt names
  // none of it either.
  const replaceTools = originProvider?.replaceTools === true;
  const { webTools, artifactTools, mcpTools, promptProviders } = replaceTools
    ? { webTools: [], artifactTools: [], mcpTools: [], promptProviders: [] }
    : toolCollection;

  // The manifest is the selection; the on-screen block names the open source.
  const selectedScopeSourceIds = prepared.sourceScope.effectiveSourceIds;
  const runtimeSourceReferences =
    selectedScopeSourceIds.length > 0
      ? await listVirtualFsSources({
          teamId: prepared.workspace.organizationId,
          workspaceId: prepared.workspace.id,
          sourceIds: selectedScopeSourceIds,
          limit: MAX_RUNTIME_SOURCE_REFERENCES + 1,
        }).catch((error) => {
          logger.warn("Failed to build selected source runtime manifest", {
            teamId: prepared.workspace.organizationId,
            workspaceId: prepared.workspace.id,
            sourceCount: selectedScopeSourceIds.length,
            error: error instanceof Error ? error.message : String(error),
          });
          return [] as VirtualFsSource[];
        })
      : [];
  const mentionedSourceReferences =
    prepared.effectiveMentionedSourceIds.length > 0
      ? await listVirtualFsSources({
          teamId: prepared.workspace.organizationId,
          workspaceId: prepared.workspace.id,
          sourceIds: prepared.effectiveMentionedSourceIds,
          limit: MAX_RUNTIME_SOURCE_REFERENCES + 1,
        }).catch((error) => {
          logger.warn("Failed to build mentioned source runtime manifest", {
            teamId: prepared.workspace.organizationId,
            workspaceId: prepared.workspace.id,
            sourceCount: prepared.effectiveMentionedSourceIds.length,
            error: error instanceof Error ? error.message : String(error),
          });
          return [] as VirtualFsSource[];
        })
      : [];
  const runtimeSourcesById = new Map<string, VirtualFsSource>();
  for (const source of [
    ...mentionedSourceReferences,
    ...runtimeSourceReferences,
  ]) {
    runtimeSourcesById.set(source.sourceId, source);
  }
  const runtimeSources = Array.from(runtimeSourcesById.values());
  const visibleSources = runtimeSources.slice(0, MAX_RUNTIME_SOURCE_REFERENCES);
  const selectedSourcesOmitted = Math.max(
    0,
    runtimeSources.length - visibleSources.length,
  );

  const sandboxPromptProvider =
    sandboxRuntime && !replaceTools
      ? () => sandboxRuntime.buildRuntimePrompt()
      : undefined;

  // Operational locators must survive history/tool-output compression. Read
  // only artifacts this user can see in this thread, not the whole workspace.
  const publishedArtifacts =
    artifactTools.length > 0
      ? (
          await listArtifactSummaryRecords({
            teamId: prepared.workspace.organizationId,
            workspaceId: prepared.workspace.id,
            threadId: prepared.thread.id,
            viewerUserId: prepared.userId,
            limit: 20,
          })
        ).items.filter((artifact) => artifact.status === "ready")
      : [];

  // Private to the person, and only in the root agent's prompt: delegates are
  // built with their own system prompts. A replace-tools origin gets none. Not
  // caught: a turn that should have memories fails rather than drop them.
  const userMemories = replaceTools
    ? []
    : await loadRuntimeMemories({
        userId: prepared.userId,
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        unattended: prepared.unattended === true,
      });

  const runtimePrompt = buildAgentRuntimeContext({
    availableWebTools: webTools.map((tool) => tool.name),
    availableArtifactTools: artifactTools.map((tool) => tool.name),
    artifactToolRuntimePromptProviders: promptProviders,
    availableMcpTools: mcpTools.map((tool) => tool.name),
    unavailableMcpServers: unavailableMcpInstallsForTurn(
      prepared,
      toolCollection,
    ).map((install) => install.name),
    turnState: prepared.turnState,
    runtimeTools: prepared.runtimeTools,
    commandSuccessCriteria: prepared.commandSuccessCriteria,
    enabledSkills: prepared.enabledSkills,
    invokedSkillIds: prepared.invokedSkillIds,
    skillCatalogAvailable:
      !replaceTools &&
      filterAllowedTools(prepared, toolCollection.skillTools).some(
        (tool) => tool.name === "search_skills",
      ),
    toolRuntimePromptProviders: sandboxPromptProvider
      ? [sandboxPromptProvider]
      : [],
    timezone: prepared.timezone,
    selectedSources: visibleSources,
    selectedSourcesOmitted,
    publishedArtifacts,
    userMemories,
    onScreen: await onScreenPromptInputForTurn({
      prepared,
      browserTurn: input.browserTurn,
      visibleSources,
      selectedSourcesOmitted,
    }),
  });

  // A host-owned conversation's provider prompt says who is (not) present;
  // the scheduled-run block would contradict its tools, so it is left out.
  const basePrompt =
    prepared.unattended && !isHostOwnedThreadOrigin(prepared.thread.origin)
      ? `${runtimePrompt}\n${SCHEDULED_RUN_PROMPT}`
      : runtimePrompt;
  const originPrompt = originProvider
    ? await originProvider.prompt(originTurnContextFor(prepared))
    : "";
  return {
    runtimePrompt: originPrompt.trim()
      ? `${basePrompt}\n${originPrompt}`
      : basePrompt,
    visibleSources,
    selectedSourcesOmitted,
  };
}

export interface ToolCollectionInput {
  prepared: PreparedThreadTurn;
  billing: ContentBillingPort;
  filesystemBackend?: FilesystemBackend;
  llm?: LlmExecutionConfig;
  traceContext?: TraceContext;
  runtime: TurnRuntime;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  runCancellation?: RunCancellationGate;
}

export interface ToolCollection {
  capabilityTools: AgentTurnTool[];
  skillTools: AgentTurnTool[];
  webTools: AgentTurnTool[];
  artifactTools: AgentTurnTool[];
  promptProviders: ArtifactToolRuntimePromptProvider[];
  connectorActionTools: Awaited<
    ReturnType<typeof buildConnectorActionToolset>
  >["tools"];
  connectorInterruptOn: Awaited<
    ReturnType<typeof buildConnectorActionToolset>
  >["interruptOn"];
  mcpTools: Awaited<
    ReturnType<typeof mcpService.buildLangChainToolsForTurn>
  >["tools"];
  connectorToolContext: ConnectorActionToolContext;
  mcpToolRuntime: Awaited<
    ReturnType<typeof mcpService.buildLangChainToolsForTurn>
  > | null;
}

export interface ThreadAgentAssemblyInput {
  prepared: PreparedThreadTurn;
  llm?: LlmExecutionConfig;
  traceContext?: TraceContext;
  toolCollection: ToolCollection;
  filesystemBackend: FilesystemBackend;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  runtimePrompt: string;
  /** Billed chat model for this turn; see CreateThreadAgentParams.model. */
  model: BaseLanguageModel;
  /** Aborts `agent.stream` (LLM + signal-aware tools) when the run is cancelled. */
  abortSignal?: AbortSignal;
  /** Reads the turn's billing scope so the credit-cap middleware can check it. */
  getBillingScope?: () => BillingScope | undefined;
  /** This turn's browser facts, resolved once per turn by the caller with
   * {@link resolveBrowserTurnForPreparedTurn} and shared with the assembly. */
  browserTurn: BrowserTurn;
}

export interface ThreadAgentAssembly {
  agent: Awaited<ReturnType<typeof createThreadAgent>>;
  agentMessages: Array<{ role: "user"; content: unknown }>;
  baseConfig: AgentRunnableConfig;
  runConfig: AgentRunnableConfig;
  runAgentStream: (
    messages: Array<{ role: "user"; content: unknown }>,
  ) => Promise<unknown>;
  /**
   * The outward-sending tools gated this turn because the chat uses a browser
   * (empty otherwise). The HITL trust gate must not auto-approve an interrupt
   * that touches one of these — a standing "always allow" never silently sends
   * page-derived data out of a browser chat.
   */
  browserOutwardGatedToolNames: ReadonlySet<string>;
}

/**
 * Skill-bundle staging request for the turn
 * (docs/architecture/sandbox-skill-staging.md). Always handed to the runtime,
 * even when the turn starts with nothing to stage: `install_skill` can add a
 * bundle mid-turn, and the sandbox stages it on first /skills use. `hasPlans`
 * keeps the empty case exactly as it was before staging existed — the prompt
 * does not announce staged scripts and /skills stays denied in execute until
 * something is registered; on images without a pre-created /skills the runtime
 * degrades safely per plan. A stored bundle's plan is a pointer and an
 * in-process zip is built once and content-cached, so the callbacks the manager
 * invokes stay cheap. `unstageable` hands the manager the skills that could not
 * be planned, which it records as failed without touching the sandbox.
 */
function skillAssetsForTurn(registry: TurnSkillSandboxAssets) {
  return {
    plans: () => registry.plans(),
    hasPlans: () => registry.hasPlans(),
    unstageable: () => registry.unstageable(),
    logger: {
      info: (message: string, meta?: Record<string, unknown>) =>
        logger.info(message, meta),
      warn: (message: string, meta?: Record<string, unknown>) =>
        logger.warn(message, meta),
    },
  };
}

/**
 * `install_skill`'s hook into the running turn: mount the skill so its files
 * are readable, and register its bundle so the sandbox can stage its scripts.
 * Registration is best effort — a bundle over the staging caps, or a turn
 * without a cloud sandbox or without execute, only means the scripts wait for
 * the next turn; the mount (and the install) stand either way.
 */
export function mountInstalledSkillForTurn(input: {
  prepared: PreparedThreadTurn;
  filesystemBackend: FilesystemBackend;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  skill: EnabledSkillDescriptor;
}) {
  const { prepared, filesystemBackend, sandboxRuntime, skill } = input;
  filesystemBackend.skillsBackend.addSkill(skill);
  // A bound PC materializes bundles under its own skills root, which commands
  // never address as /skills, so there is no first-use hook to stage from.
  if (
    !sandboxRuntime ||
    prepared.thread.executionTarget?.kind === "local" ||
    isToolDenied(prepared, AGENT_TOOL_NAMES.execute)
  ) {
    return { scriptsStageable: false };
  }
  const { rejected } = filesystemBackend.skillSandboxAssets.add([skill]);
  if (rejected.length > 0) {
    logger.warn("Installed skill cannot be staged into the running turn", {
      workspaceId: prepared.workspace.id,
      skill: skill.name,
      reason: rejected[0]!.reason,
    });
    return { scriptsStageable: false };
  }
  return { scriptsStageable: true };
}

export async function buildSandboxRuntimeForPreparedTurn(input: {
  prepared: PreparedThreadTurn;
  filesystemBackend: FilesystemBackend;
}): Promise<AgentSandboxRuntimeForTurn | null> {
  const { prepared, filesystemBackend } = input;
  // An enabled skill that cannot be staged (over a limit, malformed) does NOT
  // fail the turn — it used to, which broke every sandbox turn of the
  // workspace. The registry records and logs it, /skills commands naming it get
  // the recoverable staging error, and its instructions stay readable.
  filesystemBackend.skillSandboxAssets.add(prepared.enabledSkills);
  const skillAssets = skillAssetsForTurn(filesystemBackend.skillSandboxAssets);
  const sandboxCandidateTools = new Set([
    ...(prepared.command?.workflow?.defaultTools ?? []),
    ...Object.values(prepared.runtimeTools)
      .filter((runtimeTool) => runtimeTool.shouldBind)
      .map((runtimeTool) => runtimeTool.toolName),
  ]);
  const commandNeedsTrustedSandbox = [...sandboxCandidateTools].some(
    (toolName) => {
      const definition = getAgentToolDefinition(toolName);
      return (
        definition?.executionScope === "root_only" &&
        definition.capabilities.includes("sandbox_execute")
      );
    },
  );
  const requiredRuntimeAssetNames = [...sandboxCandidateTools].flatMap(
    (toolName) => getAgentToolDefinition(toolName)?.sandboxRuntimeAssets ?? [],
  );
  const requiredRuntimeAssetPlans = buildRequiredSandboxRuntimeAssetPlans(
    requiredRuntimeAssetNames,
  );
  const runtimeAssets =
    requiredRuntimeAssetPlans.length > 0
      ? {
          plans: async () => requiredRuntimeAssetPlans,
          logger: {
            info: (message: string, meta?: Record<string, unknown>) =>
              logger.info(message, meta),
            warn: (message: string, meta?: Record<string, unknown>) =>
              logger.warn(message, meta),
          },
        }
      : null;
  const sandboxRuntime =
    // An unattended turn never gets a sandbox: its lease would be held, and
    // billed, for as long as an approval nobody can give stays open.
    // Nor does a turn whose tools are its origin provider's only.
    prepared.unattended ||
    turnToolsReplacedByOrigin(prepared) ||
    (prepared.thread.executionTarget?.kind !== "local" &&
      isToolDenied(prepared, AGENT_TOOL_NAMES.execute) &&
      !commandNeedsTrustedSandbox)
      ? null
      : await agentSandboxService.createRuntimeForTurn({
          executionTarget: prepared.thread.executionTarget ?? { kind: "cloud" },
          // Only the descriptor fields the network policy reads; the source
          // type is the platform's record of where the skill came from.
          ...(prepared.thread.executionTarget?.kind === "local"
            ? {
                localNetworkSkills: prepared.enabledSkills.map((skill) => ({
                  name: skill.name,
                  sourceType: skill.sourceType,
                  skillMd: skill.skillMd,
                })),
              }
            : {}),
          filesystem: filesystemBackend.backend,
          context: {
            localCaller: prepared.localCaller,
            teamId: prepared.workspace.organizationId,
            workspaceId: prepared.workspace.id,
            threadId: prepared.thread.id,
            userId: prepared.userId,
            messageId: prepared.userMessage.id,
            runId: prepared.runTraceId,
            sandboxExecuteToolCallId: sandboxExecuteToolCallIdFromResume(
              prepared.toolApprovalResume,
            ),
          },
          artifacts: {
            readVersionFileBytes: async ({
              artifactId,
              artifactVersionId,
              fileName,
              maxBytes,
              signal,
            }) => {
              try {
                const { contentArtifactsService } =
                  await import("../../../artifacts");
                return await contentArtifactsService.readArtifactVersionAttachment(
                  {
                    workspaceId: prepared.workspace.id,
                    userId: prepared.userId,
                    artifactId,
                    artifactVersionId,
                    fileName,
                    maxBytes,
                    signal,
                  },
                );
              } catch (error) {
                if (
                  error instanceof ContentError &&
                  (error.statusCode === 404 || error.statusCode === 403)
                )
                  return null;
                throw error;
              }
            },
            // Workspace-scoped on purpose: an artifactId arriving from tool
            // input can only reach rows this turn's workspace could already see.
            readPrimaryBytes: async ({ artifactId, artifactVersionId }) => {
              try {
                const { contentArtifactsService } =
                  await import("../../../artifacts");
                const file = await contentArtifactsService.getArtifactFile({
                  workspaceId: prepared.workspace.id,
                  userId: prepared.userId,
                  artifactId,
                  artifactVersionId,
                });
                return {
                  bytes: file.body,
                  fileName: file.fileName,
                  ...("artifactVersionId" in file
                    ? {
                        artifactVersionId: file.artifactVersionId,
                        versionNo: file.versionNo,
                        contentDigest: file.contentDigest,
                      }
                    : {}),
                };
              } catch (error) {
                if (
                  error instanceof ContentError &&
                  (error.statusCode === 404 || error.statusCode === 403)
                )
                  return null;
                throw error;
              }
            },
          },
          skillAssets,
          ...(runtimeAssets ? { runtimeAssets } : {}),
        });

  if (sandboxRuntime) {
    sandboxRuntime.tools = filterAllowedTools(prepared, sandboxRuntime.tools);
  }

  return sandboxRuntime;
}

/**
 * Sandbox prefetch switch (S2 of the sandbox cold-start recovery contract,
 * issue #323). A code constant rather than an env var on purpose: it exists so
 * the overlap can be switched off in one place while the provider readiness
 * probe settles, not as a deployment knob.
 */
const SANDBOX_PREFETCH_ENABLED = true;

/** Tools whose first call would otherwise pay the sandbox cold start. */
const SANDBOX_PREFETCH_TRIGGER_TOOLS: readonly string[] = [
  AGENT_TOOL_NAMES.execute,
  AGENT_TOOL_NAMES.prepareSandboxWorkspace,
];

/**
 * Whether the turn will actually use the sandbox, as opposed to merely having
 * the sandbox tools bound. `execute` and `prepare_sandbox_workspace` bind on
 * every cloud turn (activation default "always") with permission "ask", so
 * "bound" would start a container (cold start + 1 h TTL) for a plain chat
 * message before the user approved any sandbox call. A turn earns the prefetch
 * only when a selected or invoked skill declares a sandbox command tool in its
 * manifest `tools`, or the tool's resolved permission is an explicit "allow"
 * (skill runtime / command workflow / persona override); and in either case
 * the tool must not be denied or disabled for the turn.
 */
function preparedTurnWillUseSandbox(prepared: PreparedThreadTurn) {
  return SANDBOX_PREFETCH_TRIGGER_TOOLS.some((toolName) => {
    if (!shouldBindAgentTool({ prepared, toolName })) {
      return false;
    }
    if (prepared.toolPermissions[toolName] === "allow") {
      return true;
    }
    return prepared.enabledSkills.some((skill) =>
      skillActivatesTool(skill, (name) => name === toolName),
    );
  });
}

/**
 * Starts the cloud sandbox acquisition for a prepared turn so the provider
 * cold start (create + readiness probe + asset staging, 21–70 s observed)
 * overlaps the model's first decision instead of being charged to the first
 * `execute` / `prepare_sandbox_workspace` call's tool budget.
 *
 * Fire-and-forget: the acquisition goes through the runtime's trusted-host
 * adapter, which calls `SandboxManager.getOrCreateThreadSandbox` with the
 * same runtime context (provider, team, workspace, thread, run, user) the
 * model-facing tools use, so the manager's per-context initialization memo
 * dedupes the two and the tools simply await the in-flight acquisition. The
 * acquisition also starts skill-bundle staging without waiting for it, so
 * staging overlaps the model's first decision too: a command that does not
 * reference /skills never waits for it, and a /skills command joins the run
 * in flight instead of restarting it. A prefetch failure is logged at debug
 * level and never affects the turn: the first real tool call re-enters the
 * same path and reports its own error.
 *
 * Only fires when the turn will actually use a sandbox command tool (see
 * preparedTurnWillUseSandbox) and the execution target is not the user's
 * bound PC (the local provider has no cold start and must not be touched
 * before the model asks for it).
 *
 * Returns whether a prefetch was started.
 */
export function prefetchSandboxForPreparedTurn(input: {
  prepared: PreparedThreadTurn;
  sandboxRuntime: AgentSandboxRuntimeForTurn | null;
  /** The run's abort signal; an already-cancelled run skips the prefetch. */
  signal?: AbortSignal;
}): boolean {
  const { prepared, sandboxRuntime, signal } = input;
  if (!SANDBOX_PREFETCH_ENABLED || !sandboxRuntime || signal?.aborted) {
    return false;
  }
  if (prepared.thread.executionTarget?.kind === "local") {
    return false;
  }
  if (!preparedTurnWillUseSandbox(prepared)) {
    return false;
  }
  // TODO(#323): pass `{ signal }` through to
  // `SandboxManager.getOrCreateThreadSandbox(context, { signal })`. The
  // manager accepts the option, but `AgentSandboxRuntimeForTurn` does not
  // expose the manager to the host; it only surfaces the trusted-host adapter,
  // whose `ensureCurrentSession()` acquires through the same memoized manager
  // path but takes no signal. A cancelled run therefore lets an in-flight
  // prefetch finish on its own (the lease release at run end reclaims it).
  void sandboxRuntime.trustedHost.ensureCurrentSession().catch((error) => {
    logger.debug("Sandbox prefetch failed; first tool call will retry", {
      threadId: prepared.thread.id,
      runId: prepared.runTraceId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  return true;
}

export async function buildThreadAgentAssembly(
  input: ThreadAgentAssemblyInput,
): Promise<ThreadAgentAssembly> {
  const {
    prepared,
    llm,
    traceContext,
    toolCollection,
    filesystemBackend,
    sandboxRuntime,
    runtimePrompt,
    model,
    abortSignal,
    getBillingScope,
  } = input;
  const {
    capabilityTools,
    skillTools,
    connectorActionTools,
    connectorInterruptOn,
    mcpTools,
    mcpToolRuntime,
  } = toolCollection;
  const promptFilesystemMounts = filesystemMountsForPrompt({
    filesystemBackend,
    sandboxRuntime,
  });
  const backend = buildAgentBackend({
    filesystemBackend,
    sandboxRuntime,
    executeToolCallId: sandboxExecuteToolCallIdFromResume(
      prepared.toolApprovalResume,
    ),
    // Cloud sandboxes only: a bound PC stages skills under its own root,
    // which commands never address as /skills.
    skillRuns:
      sandboxRuntime && !filesystemBackend.localFiles
        ? createSkillRunObserver({
            workspaceId: prepared.workspace.id,
            stagedSkills: () =>
              filesystemBackend.skillSandboxAssets.stagedSkills(),
          })
        : null,
  });
  const filesystemPermissions = filesystemPermissionsForMounts(
    promptFilesystemMounts,
  );
  const fileImages = new FileImageContext();
  const fileRoot = filesystemBackend.localFiles
    ? sandboxRuntime?.pathPolicy.workspaceRoot
    : "/files";
  const fileScopeId = JSON.stringify([
    prepared.workspace.organizationId,
    prepared.workspace.id,
    prepared.thread.id,
  ]);
  const fileReader = fileRoot
    ? createFileReader({
        backend,
        root: fileRoot,
        backendKind: filesystemBackend.localFiles ? "local_fs" : "cloud_vfs",
        scopeId: fileScopeId,
        signal: abortSignal,
        download: filesystemBackend.localFiles
          ? (path, signal) =>
              sandboxRuntime!.trustedHost.downloadCurrentFile({
                sandboxPath: path,
                signal,
              })
          : async (path, signal) => {
              const { file, bytes } = await workingFilesService.readBytes({
                workspaceId: prepared.workspace.id,
                threadId: prepared.thread.id,
                userId: prepared.userId,
                path,
                signal,
              });
              return {
                bytes,
                metadata: {
                  fileId: file.id,
                  origin: file.origin,
                  revision: `sha256:${file.contentHash}`,
                },
              };
            },
      })
    : null;
  const fileTools =
    fileReader && fileRoot
      ? [
          createViewImageTool({
            read: fileReader,
            images: fileImages,
            signal: abortSignal,
            citationRegistry: filesystemBackend.citationRegistry,
            supportsImageInput:
              (
                prepared.chatProfile.configJson as Record<
                  string,
                  unknown
                > | null
              )?.supportsImageInput === true,
          }),
          ...createFileDocumentTools({
            read: fileReader,
            backend,
            root: fileRoot,
            scopeId: fileScopeId,
            signal: abortSignal,
            citationRegistry: filesystemBackend.citationRegistry,
            nativeSearch: filesystemBackend.localFiles
              ? async (paths, query, signal) => {
                  const target = prepared.thread.executionTarget;
                  if (target?.kind !== "local" || !sandboxRuntime)
                    throw new ContentError(
                      409,
                      "LOCAL_FILES_UNAVAILABLE",
                      "The bound computer is unavailable.",
                    );
                  const result = await sandboxRuntime.backend.searchNativeFiles(
                    paths,
                    query,
                    {
                      literal: true,
                      ignoreCase: true,
                      firstPerFile: true,
                      signal,
                    },
                  );
                  return {
                    matchedPaths: result.matches.map((match) => match.path),
                    visitedPaths: result.visitedPaths,
                    skipped: result.skipped,
                  };
                }
              : undefined,
          }),
        ]
      : [];
  // The root-only private-to-the-person tools (memory save/forget and chat
  // history search/read), bound only on a memory-eligible attended turn. An
  // unattended, replace-tools, or host-owned turn is never eligible, so the
  // eligibility read is skipped for it.
  const memoryTools =
    prepared.unattended ||
    turnToolsReplacedByOrigin(prepared) ||
    isHostOwnedThreadOrigin(prepared.thread.origin)
      ? []
      : await buildMemoryAgentToolsForTurn({ prepared, llm });
  // The read-only browser tools (Issue #810), bound only when the creator chose
  // a browser for this attended, private, top-level chat. `root_only` keeps
  // them off every sub-agent. `isBrowserTurn` is wider than `boundDeviceId`: it
  // also fires when the chat has used a browser before, which gates the outward
  // tools even on a scheduled or shared follow-up.
  const { browserTurn } = input;
  const browserSupportsImageInput = chatProfileSupportsImageInput(prepared);
  const browserTools = browserTurn.boundDeviceId
    ? createBrowserAgentTools({
        deviceId: browserTurn.boundDeviceId,
        userId: prepared.userId,
        threadId: prepared.thread.id,
        runId: browserTurnId(prepared),
        supportsImageInput: browserSupportsImageInput,
        images: fileImages,
        markUsed: () => markBrowserUsed(prepared.thread.id),
      })
    : [];
  // A persona-owned thread binds only the persona's allowlisted tools. The
  // permissions already deny registry tools it may not use; this pass also drops
  // connector, MCP, and sandbox tools, which are bound under their own names.
  const persona = prepared.persona ?? null;
  const attendedTools = filterToolsForPersona(
    persona,
    filterCommandPolicyTools(prepared, [
      ...filterAllowedTools(prepared, fileTools),
      ...filterAllowedTools(prepared, capabilityTools),
      ...filterAllowedTools(prepared, skillTools),
      ...filterAllowedTools(prepared, memoryTools),
      ...filterAllowedTools(prepared, browserTools),
      ...currentPageReadToolsForTurn(prepared, browserTurn),
      ...connectorActionTools,
      ...mcpTools,
      ...(sandboxRuntime?.tools ?? []),
    ]),
  );
  // On a browser turn every outward-sending tool bound this turn needs
  // approval, overriding any "allow"/remembered/"always allow" setting. Connector
  // writes already gate (they are in `connectorInterruptOn`); the reads are the
  // ones without a gate yet. A denied tool is already dropped by
  // `filterAllowedTools`, so it never lands here — deny stays deny.
  const browserOutwardNames = browserTurn.isBrowserTurn
    ? browserOutwardToolNames({
        boundToolNames: attendedTools.map((tool) => tool.name),
        mcpToolNames: mcpTools.map((tool) => tool.name),
        connectorReadToolNames: connectorActionTools
          .map((tool) => tool.name)
          .filter((name) => !(name in connectorInterruptOn)),
      })
    : new Set<string>();
  // Memory writes (`memory_save` / `memory_forget`) are `allow` by default, so a
  // page the agent is driving could write the person's long-term memory with no
  // prompt. On a browser turn they are forced to the prompt (joined to the
  // outward gates below) AND excluded from trust-rule auto-approval (joined to
  // the gated-name set). Only those bound this turn (a memory-eligible browser
  // turn) appear; off a browser turn this is empty.
  const browserMemoryMutationNames = browserMemoryMutationToolNames({
    isBrowserTurn: browserTurn.isBrowserTurn,
    boundToolNames: attendedTools.map((tool) => tool.name),
  });
  const browserOutwardGates = browserOutwardInterruptConfigs(
    new Set<string>([...browserOutwardNames, ...browserMemoryMutationNames]),
  );
  // Connector WRITE tools keep their own connector approval card (they are in
  // `connectorInterruptOn`) and are deliberately NOT added to the browser outward
  // gates. But on a browser turn they still join the trust-suppression set so a
  // standing trust rule cannot silently auto-approve one; the hitl handler
  // applies that set to the root and the general-purpose child alike (explore and
  // plan never receive connector tools). Off a browser turn it is empty.
  const browserConnectorWriteNames = browserConnectorWriteToolNames({
    isBrowserTurn: browserTurn.isBrowserTurn,
    connectorActionToolNames: connectorActionTools.map((tool) => tool.name),
    connectorInterruptToolNames: Object.keys(connectorInterruptOn),
    boundToolNames: attendedTools.map((tool) => tool.name),
  });
  // File / artifact / VFS writers that already ask by default but whose standing
  // trust-rule auto-approval must be suppressed on a browser turn (trust
  // suppression only — they keep their own prompt and are not added to the
  // outward gates). Off a browser turn it is empty.
  const browserPersistentWriteNames = browserPersistentWriteToolNames({
    isBrowserTurn: browserTurn.isBrowserTurn,
    boundToolNames: attendedTools.map((tool) => tool.name),
  });
  // With nobody present a tool that would ask for approval is not offered at
  // all, so the turn has no approval to wait for and nothing to auto-approve.
  // An unattended turn therefore gets no browser outward gate here; instead the
  // outward tools are removed from its bound set below.
  const browserTurnRestricted =
    Boolean(prepared.unattended) || turnToolsReplacedByOrigin(prepared);
  const approvalGates = {
    ...(sandboxRuntime?.interruptOn ?? {}),
    ...(mcpToolRuntime?.interruptOn ?? {}),
    ...connectorInterruptOn,
    ...createSkillToolInterruptConfigs(),
    ...(browserTurnRestricted ? {} : browserOutwardGates),
  };
  // A conversation a host owns (see origin-providers.ts) adds its provider's
  // tools: instead of the turn's own (a Router) or next to them (a Worker).
  // In an unattended run the provider's tools are allowed on top of the
  // allow-list; nothing else is widened.
  const originProvider = originTurnProviderFor(prepared);
  const replaceTools = originProvider?.replaceTools === true;
  const originTools = originProvider
    ? await originProvider.tools(originTurnContextFor(prepared))
    : [];
  const turnTools = originProvider
    ? withOriginTools(
        replaceTools ? [] : attendedTools,
        originTools,
        new Set(Object.keys(approvalGates)),
      )
    : attendedTools;
  // A replace-tools turn is held to the unattended filesystem, approval and
  // askUser policy even if a person is somehow present: its provider's tools
  // are the whole of what it may do.
  const restricted = Boolean(prepared.unattended) || replaceTools;
  const unattendedBoundTools = prepared.unattended
    ? filterToolsForUnattendedRun(turnTools, {
        gatedToolNames: new Set(Object.keys(approvalGates)),
        extraAllowed: new Set(originTools.map((tool) => tool.name)),
      })
    : turnTools;
  // An unattended turn on a chat that uses a browser cannot ask anyone to
  // approve an outward send, so those tools are not offered at all rather than
  // left ungated.
  const boundTools =
    browserTurn.isBrowserTurn && restricted
      ? unattendedBoundTools.filter(
          (tool) => !browserOutwardNames.has(tool.name),
        )
      : unattendedBoundTools;
  const inheritableTools = filterInheritableAgentTools(boundTools);
  const searchSourcesTool = boundTools.find(
    (candidate) => candidate.name === AGENT_TOOL_NAMES.searchSources,
  ) as StructuredToolInterface | undefined;
  const interpreterAllowedTools = INTERPRETER_MAX_TOOL_NAMES.filter(
    (toolName): toolName is InterpreterReadToolName =>
      getToolPermission(prepared, toolName) === "allow" &&
      (toolName !== AGENT_TOOL_NAMES.searchSources ||
        Boolean(searchSourcesTool)),
  );
  const interpreterMiddleware = restricted
    ? []
    : createInterpreterMiddlewareForTurn({
        allowedTools: interpreterAllowedTools,
        backend: filesystemBackend.localFiles
          ? backend
          : filesystemBackend.backend,
        readRoots: filesystemBackend.localFiles
          ? [
              "/kb",
              ...(sandboxRuntime
                ? [sandboxRuntime.pathPolicy.workspaceRoot]
                : []),
            ]
          : undefined,
        context: {
          runId: prepared.runTraceId,
          teamId: prepared.workspace.organizationId,
          workspaceId: prepared.workspace.id,
          threadId: prepared.thread.id,
          turnId: prepared.userMessage.id,
          userId: prepared.userId,
        },
        searchSourcesTool,
        traceContext,
      });
  const commandTargetToolName =
    prepared.commandSuccessCriteria.kind === "none"
      ? null
      : prepared.commandSuccessCriteria.toolName;

  if (
    prepared.command?.workflow?.execution === "agent" &&
    commandTargetToolName &&
    !boundTools.some((tool) => tool.name === commandTargetToolName)
  ) {
    throw new Error(
      `Command target tool '${commandTargetToolName}' was not bound before agent creation.`,
    );
  }

  const interruptOn = restricted ? {} : approvalGates;
  if (sandboxRuntime) {
    agentSandboxService.warnIfHitlBypassed({
      interruptOn,
      boundSandboxToolNames: sandboxRuntime.tools.map((tool) => tool.name),
    });
  }

  const skills = prepared.enabledSkills.length > 0 ? ["/skills/"] : undefined;
  // One wall clock for the root and every child scope of this run, keyed by
  // the durable run row (the trace id is regenerated per prepare) with one
  // origin: a child spawned late in the run inherits the run's remaining time.
  const wallClockRunId = prepared.threadRunId ?? prepared.runTraceId;
  const turnStartedAtMs = Date.now();
  const childMiddleware = (subagentType: string) => [
    // The general-purpose child would otherwise get the default filesystem
    // tools, writes included; the read-scoped children bring their own.
    ...(prepared.unattended && subagentType === "general-purpose"
      ? [unattendedFilesystemMiddleware(backend)]
      : []),
    fileImages.middleware(),
    ...createSourceWeftSubagentMiddlewareStack({
      ...(subagentType === "general-purpose" && !prepared.unattended
        ? { interruptOn }
        : {}),
      askUser: !prepared.unattended,
      backend,
      chatProfileConfig: prepared.chatProfile.configJson,
      model,
      traceContext,
      runId: wallClockRunId,
      turnStartedAtMs,
      creditCap: prepared.creditCap,
      getBillingScope,
      toolObservabilityContext: {
        runId: prepared.runTraceId,
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        userId: prepared.userId,
        userMessageId: prepared.userMessage.id,
        subagentType,
      },
    }),
  ];

  // Define general-purpose explicitly so child retries, limits, summary policy,
  // billing model, skills, HITL, and observability do not depend on Deep Agents'
  // partial parent-middleware propagation. The roster mirrors Claude's Agent
  // tool: general-purpose (full) plus the read-only explore and plan delegates.
  // A replace-tools turn delegates nothing; its `task` tool is excluded below.
  const subagents = replaceTools
    ? []
    : [
        createGeneralPurposeSubagent({
          availableTools: inheritableTools,
          interruptOn,
          middleware: childMiddleware("general-purpose"),
          skills,
        }),
        createExploreSubagent({
          availableTools: inheritableTools,
          backend,
          middleware: childMiddleware("explore"),
          // The read-only delegates default to no HITL, but on a browser turn
          // they get the outward-tool gates so they cannot exfiltrate
          // page-derived data without the same approval the root has.
          interruptOn: restricted ? {} : browserOutwardGates,
          workingDirectory: filesystemBackend.localFiles
            ? sandboxRuntime?.pathPolicy.workspaceRoot
            : undefined,
        }),
        createPlanSubagent({
          availableTools: inheritableTools,
          backend,
          middleware: childMiddleware("plan"),
          interruptOn: restricted ? {} : browserOutwardGates,
          workingDirectory: filesystemBackend.localFiles
            ? sandboxRuntime?.pathPolicy.workspaceRoot
            : undefined,
        }),
      ];

  const agent = await createThreadAgent({
    model,
    modelAlias: prepared.modelAlias,
    providerModel: prepared.providerModel,
    gatewayConfigId: prepared.chatProfile.gatewayConfigId,
    tools: boundTools,
    subagents,
    backend,
    filesystemMounts: promptFilesystemMounts,
    skills,
    permissions: restricted
      ? UNATTENDED_FILESYSTEM_PERMISSIONS
      : persona?.filesystemPermissions
        ? [...persona.filesystemPermissions]
        : filesystemPermissions,
    runtimePrompt,
    personaPrompt: persona?.systemPrompt,
    chatProfileConfig: prepared.chatProfile.configJson,
    commandExecutionPolicy: commandExecutionPolicyFor(prepared),
    extraMiddleware: [
      ...(restricted ? [unattendedFilesystemMiddleware(backend)] : []),
      ...(replaceTools ? [createOriginToolExclusionMiddleware()] : []),
      ...interpreterMiddleware,
      fileImages.middleware(),
    ],
    unattended: restricted,
    // Reuse the eligibility already decided when binding the memory tools
    // (non-empty only on an eligible turn); an ineligible turn scrubs memory
    // from its model and summarizer input.
    memoryEligible: memoryTools.length > 0,
    // Browser page text stays in the model's own view only while a browser is
    // bound this turn; an ineligible/unbound turn scrubs it (Issue #810, C1).
    browserBound: browserTurn.boundDeviceId !== null,
    // Text read from the page beside the side panel stays in the model's view
    // for the creator's own attended, private, top-level chat — also on a
    // later turn from the web app — and is scrubbed anywhere else (#793).
    currentPageVisible: browserTurn.eligible,
    // A replace-tools turn's provider prompt is its whole instruction set:
    // no to-do list and no chat base prompt (evidence, citations, files).
    ...(replaceTools ? { todoList: false, chatBasePrompt: false } : {}),
    creditCap: prepared.creditCap,
    getBillingScope,
    contextCompressionReportKey: prepared.userMessage.id,
    traceContext,
    runId: wallClockRunId,
    turnStartedAtMs,
    toolObservabilityContext: {
      runId: prepared.runTraceId,
      teamId: prepared.workspace.organizationId,
      workspaceId: prepared.workspace.id,
      threadId: prepared.thread.id,
      userId: prepared.userId,
      userMessageId: prepared.userMessage.id,
    },
    execution: {
      executionMode: llm?.executionMode,
      profileAlias:
        llm?.executionMode === "BYOK" ? undefined : prepared.profileAlias,
      providerHint: llm?.providerHint,
      byokModelId: llm?.byokModelId,
      credentialId: llm?.credentialId,
      byok: llm?.byok,
      thinking: llm?.thinking,
      metadata: {
        traceId: traceContext?.traceId,
        parentSpanId: traceContext?.parentSpanId,
        ...(llm?.executionMode === "BYOK"
          ? {}
          : { profileAlias: prepared.profileAlias }),
        modelAlias: prepared.modelAlias,
        providerModel: llm?.providerModel ?? prepared.providerModel,
        ...(llm?.executionMode === "BYOK"
          ? {
              executionMode: "BYOK",
              byokModelId: llm.byokModelId,
              credentialId: llm.credentialId,
              keySource: "byokCredential",
            }
          : { executionMode: llm?.executionMode ?? "GLOBAL" }),
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        userId: prepared.userId,
        threadId: prepared.thread.id,
        messageId: prepared.userMessage.id,
        observationName: "agent_generation",
        feature: "chat",
        team_id: prepared.workspace.organizationId,
        workspace_id: prepared.workspace.id,
        user_id: prepared.userId,
        thread_id: prepared.thread.id,
        message_id: prepared.userMessage.id,
        invoked_skill_ids: prepared.invokedSkillIds,
        selected_skill_ids: prepared.enabledSkills.map(
          (skill) => skill.workspaceSkillId,
        ),
        skill_ids: prepared.enabledSkills.map(
          (skill) => skill.workspaceSkillId,
        ),
        selected_skill_count: prepared.enabledSkills.length,
        skill_versions: prepared.enabledSkills.map((skill) => ({
          skillId: skill.workspaceSkillId,
          versionId: skill.skillVersionId,
          version: skill.version,
        })),
      },
    },
    // No gate is left to interrupt on, so no approval middleware is attached.
    ...(restricted ? {} : { interruptOn }),
  });

  const agentMessages = [
    {
      role: "user" as const,
      content: prepared.agentMessageContent,
    },
  ];

  const baseConfig = resolveAgentBaseConfig({
    agentBaseCheckpoint: prepared.agentBaseCheckpoint,
    agentMode: prepared.agentMode,
    agentRunThreadId: prepared.agentRunThreadId,
  });

  const runConfig = {
    ...baseConfig,
    configurable: {
      ...((baseConfig as { configurable?: Record<string, unknown> })
        .configurable ?? {}),
      team_id: prepared.workspace.organizationId,
      workspace_id: prepared.workspace.id,
      user_id: prepared.userId,
      sourceweft_thread_id: prepared.thread.id,
      invoked_skill_ids: prepared.invokedSkillIds,
      selected_skill_ids: prepared.enabledSkills.map(
        (skill) => skill.workspaceSkillId,
      ),
      skill_ids: prepared.enabledSkills.map((skill) => skill.workspaceSkillId),
      selected_skill_count: prepared.enabledSkills.length,
      skill_versions: prepared.enabledSkills.map((skill) => ({
        skillId: skill.workspaceSkillId,
        versionId: skill.skillVersionId,
        version: skill.version,
      })),
    },
    // Consumed via `agent.streamEvents(…, { version: "v3" })` (see
    // `runAgentStream`). v3 is built on `graph.stream({ subgraphs: true })`, so a
    // `task` delegate's tool events still arrive namespaced
    // `["tools:<branchId>", …]` and the runner reuses subagent-namespace.ts to
    // group each sub-agent's tool calls under its own card — the same
    // load-bearing guard drops every sub-agent event EXCEPT `tools`. `streamMode`
    // is no longer set: v3 exposes messages/tools/custom/updates/checkpoints on
    // one normalized ProtocolEvent stream.
    // Cancels the LLM stream and stops scheduling further steps when the run is
    // aborted. The tool-timeout middleware merges this signal into its Host
    // configurable side channel so tool cleanup can settle before invoke ends.
    ...(abortSignal ? { signal: abortSignal } : {}),
  } satisfies AgentRunnableConfig;

  const runAgentStream = (
    messages: Array<{ role: "user"; content: unknown }>,
  ) => {
    const stream = async () => {
      let effectiveRunConfig = runConfig as AgentRunnableConfig;
      if (prepared.refreshAgentStepBudget) {
        effectiveRunConfig = await carryAgentStepBudgetIntoRefresh({
          agent: agent as unknown as RefreshBudgetAgent,
          destination: effectiveRunConfig,
          userMessageId: prepared.userMessage.id,
          ...prepared.refreshAgentStepBudget,
        });
      }
      if (skills) {
        // Since deepagents 1.14 this channel holds the last value written (no
        // merging reducer), so the turn's list replaces the stored one as is.
        const checkpointConfig = await agent.updateState(effectiveRunConfig, {
          skillsMetadata: skillMetadataForTurn(prepared.enabledSkills),
        });
        if (!checkpointConfig || typeof checkpointConfig !== "object") {
          throw new ContentError(
            500,
            "SKILL_CHECKPOINT_UPDATE_FAILED",
            "Deep Agents did not return a checkpoint configuration after replacing turn skills",
            { recoverable: true },
          );
        }
        const checkpointRunConfig = checkpointConfig as AgentRunnableConfig;
        effectiveRunConfig = {
          ...runConfig,
          ...checkpointRunConfig,
          configurable: {
            ...((runConfig as { configurable?: Record<string, unknown> })
              .configurable ?? {}),
            ...((
              checkpointRunConfig as {
                configurable?: Record<string, unknown>;
              }
            ).configurable ?? {}),
          },
        } as AgentRunnableConfig;
      }
      // Only a new user message pins: an approval resume re-enters with a
      // Command and must not add the instructions a second time. The state key
      // exists only when the skills middleware is mounted.
      const pinnedSkills = skills ? pinnedSkillNamesForTurn(prepared) : [];
      return agent.streamEvents(
        {
          messages,
          ...(pinnedSkills.length > 0 ? { pinnedSkills } : {}),
        } as never,
        {
          ...effectiveRunConfig,
          version: "v3",
        } as never,
      ) as Promise<unknown>;
    };
    return stream();
  };

  return {
    agent,
    agentMessages,
    baseConfig,
    runConfig,
    runAgentStream,
    // Gated only on an attended browser turn; a restricted turn removes the
    // outward tools instead of gating, so there is nothing for the trust gate to
    // skip. Connector writes, memory writes and the persistent file/VFS writers
    // keep their own prompt (memory gains one via the outward gates) but still
    // join this set so a standing trust rule cannot silently auto-approve them.
    browserOutwardGatedToolNames: restricted
      ? new Set<string>()
      : new Set<string>([
          ...browserOutwardNames,
          ...browserConnectorWriteNames,
          ...browserMemoryMutationNames,
          ...browserPersistentWriteNames,
        ]),
  };
}

export async function buildToolCollection(
  input: ToolCollectionInput,
): Promise<ToolCollection> {
  const {
    prepared,
    billing,
    filesystemBackend,
    llm,
    traceContext,
    runtime,
    sandboxRuntime,
    runCancellation,
  } = input;

  const capabilityAgentTools = await createCapabilityAgentToolsForTurn({
    prepared,
    billing,
    filesystemBackend,
    llm,
    traceContext,
    runtime,
    sandboxRuntime,
    runCancellation,
  });

  const actionApprovalCursor: ConnectorActionApprovalCursor = { value: 0 };
  const actionApprovalScope =
    prepared.agentMode === "replay" && prepared.agentBaseCheckpoint
      ? buildConnectorActionApprovalScope({
          threadId: prepared.agentBaseCheckpoint.threadId,
          checkpointId: prepared.agentBaseCheckpoint.checkpointId,
        })
      : buildConnectorActionApprovalScope({
          threadId: prepared.agentRunThreadId,
        });
  const actionExecutionCursor: ConnectorActionExecutionCursor | undefined =
    prepared.toolApprovalResume?.sourceweft?.connectorActions?.length
      ? {
          refs: prepared.toolApprovalResume.sourceweft.connectorActions,
          value: 0,
        }
      : undefined;
  const sandboxActionExecutionCursor: SandboxActionExecutionCursor | undefined =
    prepared.toolApprovalResume?.sourceweft?.sandboxActions?.length
      ? {
          refs: prepared.toolApprovalResume.sourceweft.sandboxActions,
          value: 0,
        }
      : undefined;
  const connectorToolContext = {
    actionApprovalCursor,
    actionExecutionCursor,
    actionApprovalScope,
    sandboxActionExecutionCursor,
    sourceUserMessageId: prepared.userMessage.id,
    ...(prepared.assistantMessageId
      ? { sourceAssistantMessageId: prepared.assistantMessageId }
      : {}),
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    userId: prepared.userId,
  };
  const connectorActionToolset =
    await buildConnectorActionToolset(connectorToolContext);
  const connectorActionTools = filterAllowedTools(
    prepared,
    connectorActionToolset.tools,
  );

  const mcpToolRuntime =
    prepared.mcpInstallIds.length > 0
      ? await mcpService.buildLangChainToolsForTurn({
          workspaceId: prepared.workspace.id,
          userId: prepared.userId,
          threadId: prepared.thread.id,
          runId: prepared.runTraceId,
          installIds: prepared.mcpInstallIds,
          ...(prepared.toolApprovalResume?.sourceweft?.mcpActions?.length
            ? { mcpActions: prepared.toolApprovalResume.sourceweft.mcpActions }
            : {}),
        })
      : null;
  const mcpTools = mcpToolRuntime?.tools ?? [];

  const collection: ToolCollection = {
    capabilityTools: [...capabilityAgentTools.tools],
    skillTools: buildSkillAgentTools({
      teamId: prepared.workspace.organizationId,
      workspaceId: prepared.workspace.id,
      userId: prepared.userId,
      ...(filesystemBackend
        ? {
            mountSkill: (skill) =>
              mountInstalledSkillForTurn({
                prepared,
                filesystemBackend,
                sandboxRuntime,
                skill,
              }),
          }
        : {}),
    }),
    webTools: [...capabilityAgentTools.webTools],
    artifactTools: [...capabilityAgentTools.artifactTools],
    promptProviders: [...capabilityAgentTools.promptProviders],
    connectorActionTools,
    connectorInterruptOn: connectorActionToolset.interruptOn,
    mcpTools,
    connectorToolContext,
    mcpToolRuntime,
  };
  return prepared.unattended
    ? restrictToolCollectionForUnattendedRun(collection)
    : collection;
}

/**
 * What is left of a turn's tools when nobody is present: only what the
 * unattended policy allows. Applied to the collection, and again at binding,
 * so the runtime prompt never names a tool the turn does not have.
 */
export function restrictToolCollectionForUnattendedRun(
  collection: ToolCollection,
): ToolCollection {
  const policy = {
    gatedToolNames: new Set([
      ...Object.keys(collection.mcpToolRuntime?.interruptOn ?? {}),
      ...Object.keys(collection.connectorInterruptOn),
      ...Object.keys(createSkillToolInterruptConfigs()),
    ]),
  };
  return {
    ...collection,
    capabilityTools: filterToolsForUnattendedRun(
      collection.capabilityTools,
      policy,
    ),
    skillTools: [],
    webTools: filterToolsForUnattendedRun(collection.webTools, policy),
    artifactTools: [],
    promptProviders: [],
    connectorActionTools: [],
    connectorInterruptOn: {},
    mcpTools: filterToolsForUnattendedRun(collection.mcpTools, policy),
  };
}
