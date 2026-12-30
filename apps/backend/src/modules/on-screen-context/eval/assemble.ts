/**
 * Assembles the first model request of one on-screen judgement case (#793,
 * plan Task 9) with the production prompt code, without a database, a
 * provider call or a checkpoint store. `scripts/eval-on-screen.ts` drives it.
 *
 * Production code, unchanged:
 * - `currentPageReadForTurn` / `currentPageReadToolsForTurn`: whether
 *   `read_current_page` is bound and what it may ask for (screenshot is never
 *   offered in this build), and the tool itself.
 * - `onScreenSchema`: the case's `onScreen` parsed as a chat request's is
 *   (the side panel's page title normalised).
 * - `onScreenPromptInputForTurn`: the `<on_screen>` input, including the /kb
 *   path of an open source (its source listing is injected: fake sources)
 *   and the title of the page beside the panel.
 * - `buildAgentRuntimeContext` -> `buildOnScreenPrompt`: the runtime context.
 * - `createThreadAgent`: the chat base prompt, the SourceWeft middleware stack
 *   (askUser, todos, filesystem tool descriptions, ...) and Deep Agents' own
 *   tools and prompts, with the explore / plan / general-purpose delegates.
 * - Tool definitions built by their production constructors: web search and
 *   fetch, memory, chat history; `prepare_sandbox_workspace` and
 *   `collect_sandbox_outputs` use the production names, descriptions and
 *   schemas with a body that is never run, and `execute` is Deep Agents' own
 *   over a sandbox backend that runs nothing.
 *
 * Replaced: the preview lookup (`resolveViewing`) by `PREVIEW_OBJECTS`, the
 * source listing by the case's fake sources, the checkpointer by an in-memory
 * one, and the model by one that records its request and answers nothing.
 * - `web_search` / `web_fetch` and `publish_artifact` (and
 *   `review_html_visuals` when production binds it), each from its
 *   capability's own `createCapabilityAgentTools`, loaded through
 *   `loadBuiltinCapabilityModule` as the turn's tool binder loads it, with
 *   services that are never called; the publish-artifact tool's runtime
 *   prompt lines and the open artifact in the thread's artifact manifest.
 * - A web page attached with the message (the side panel's manual "read"),
 *   appended by `createWebPageParts` + `appendWebPagesToAgentContent`.
 * - A held-out case's earlier turns (`context.history`), sent as plain
 *   user/assistant messages before the message, in place of the thread
 *   history production loads from its checkpoint.
 *
 * Not bound (they need the capability registry's database records): tables,
 * study material, images, video, MCP, connectors, skills.
 */
import {
  AIMessage,
  HumanMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";
import { MemorySaver } from "@langchain/langgraph";
import { StateBackend } from "deepagents";
import { onScreenSchema } from "@sourceweft/contracts/on-screen";
import { buildVirtualSource } from "@sourceweft/builtin-vfs";
import { loadBuiltinCapabilityModule } from "@sourceweft/agent-tool-registry/server";
import {
  buildSandboxRuntimePrompt,
  collectSandboxOutputsSchema,
  COLLECT_SANDBOX_OUTPUTS_TOOL_NAME,
  PREPARE_SANDBOX_TOOL_NAME,
  prepareSandboxWorkspaceSchema,
  sandboxToolDescriptions,
  type SandboxProviderPathPolicy,
} from "@sourceweft/builtin-tool-sandbox";
import type { PageReadEligibility } from "../eligibility";
import type { ResolvedViewing } from "../viewing";
import { createThreadAgent } from "../../threads/agent";
import { createSourceWeftSubagentMiddlewareStack } from "../../threads/agent/middleware";
import { buildAgentRuntimeContext } from "../../threads/agent/prompts/agent-runtime-context";
import { createGeneralPurposeSubagent } from "../../threads/agent/subagents/general-purpose";
import { createExploreSubagent } from "../../threads/agent/subagents/explore";
import { createPlanSubagent } from "../../threads/agent/subagents/plan";
import {
  currentPageReadToolsForTurn,
  filesystemMountsForPrompt,
  onScreenPromptInputForTurn,
  type FilesystemBackend,
} from "../../threads/agent/turn/turn-assembly";
import {
  filterInheritableAgentTools,
  isToolDenied,
  shouldBindAgentTool,
} from "../../threads/agent/turn/tool-utils";
import type { ArtifactToolRuntimePromptProvider } from "../../threads/agent/prompts/tool-prompt-provider";
import {
  appendWebPagesToAgentContent,
  createWebPageParts,
} from "../../threads/turn/message-web-page-parts";
import type { PreparedThreadTurn } from "../../threads";
import { createDefaultFilesystemMounts } from "../../threads/agent/filesystem-capabilities";
import { createChatHistoryAgentTools } from "../../threads/agent/chat-history-tools";
import { createMemoryAgentTools } from "../../memory";
import type { VirtualFsSource } from "../../threads/agent/database-vfs-store";
import { createPreparedThreadTurn } from "../../../test/prepared-turn";
import { createBrowserTurn } from "../../../test/browser-turn";
import { ScriptedChatModel } from "../../../test/chat-model";
import {
  PREVIEW_OBJECTS,
  type FakeSource,
  type OnScreenEvalCase,
  type PreviewObject,
} from "./cases";

/** One model request, as the model would receive it. */
export type AssembledRequest = {
  /** System prompt and conversation, after every middleware ran. */
  messages: BaseMessage[];
  /** The tools as bound (LangChain tool objects), to bind again for real. */
  tools: unknown[];
  /** Options the agent passed with the tools (tool choice, ...). */
  toolOptions: Record<string, unknown> | undefined;
  /** The same tools as OpenAI function definitions, for counting. */
  toolDefinitions: ReturnType<typeof convertToOpenAITool>[];
  pageRead: PageReadEligibility;
};

/** Records the request instead of calling a provider, and ends the turn. */
class RecordingModel extends ScriptedChatModel {
  boundTools: unknown[] = [];
  boundOptions: Record<string, unknown> | undefined;
  requests: BaseMessage[][] = [];
  constructor() {
    super((messages) => {
      this.requests.push(messages);
      return new AIMessage("recorded");
    });
  }
  override bindTools(tools?: unknown[], options?: Record<string, unknown>) {
    this.boundTools = tools ?? [];
    this.boundOptions = options;
    return this;
  }
}

/**
 * A sandbox backend that runs nothing: Deep Agents then binds its own
 * `execute` tool and execution prompt, as it does over the production
 * sandbox backend.
 */
class NonExecutingSandboxBackend extends StateBackend {
  readonly id = "on-screen-eval-sandbox";
  async execute(): Promise<never> {
    throw new Error("the on-screen evaluation never runs a command");
  }
}

const EVAL_TIMEZONE = { zh: "Asia/Shanghai", en: "America/Los_Angeles" };

/** A cloud sandbox's paths, as the default E2B provider declares them. */
const SANDBOX_PATH_POLICY: SandboxProviderPathPolicy = {
  workspaceRoot: "/workspace",
  defaultCwd: "/workspace",
  prepareTargetRoots: ["/workspace"],
  collectSourceRoots: ["/workspace"],
  readWriteRoots: ["/workspace"],
};

function virtualSource(source: FakeSource): VirtualFsSource {
  return buildVirtualSource({
    sourceId: source.id,
    sourceType: source.type,
    title: source.title,
    fileName: source.fileName ?? null,
    chunkCount: 24,
    sizeBytes: 48_000,
    mimeType: null,
    updatedAt: "2026-12-10T08:00:00.000Z",
  });
}

function previewSource(object: PreviewObject): FakeSource | null {
  return object.kind === "source" || object.kind === "citation"
    ? object.source
    : null;
}

/** What `resolveViewing` would return for a fake preview id. */
export function resolveFakeViewing(
  evalCase: OnScreenEvalCase,
): ResolvedViewing | null {
  const requested = evalCase.onScreen.viewing;
  if (!requested) return null;
  const object = PREVIEW_OBJECTS[requested.id];
  if (!object || object.kind !== requested.kind) return null;
  switch (object.kind) {
    case "artifact":
      return {
        context: {
          kind: "artifact",
          id: object.id,
          title: object.title,
          type: object.type,
          ...(object.status ? { status: object.status } : {}),
        },
        sourceId: null,
      };
    case "workfile":
      return {
        context: {
          kind: "workfile",
          id: object.id,
          title: object.title,
          type: object.type,
          path: object.path,
        },
        sourceId: null,
      };
    case "source":
      return {
        context: {
          kind: "source",
          id: object.id,
          title: object.source.title,
          type: object.source.type,
        },
        sourceId: object.source.id,
      };
    case "citation":
      return {
        context: {
          kind: "citation",
          id: object.id,
          title: object.source.title,
          type: object.source.type,
          location: object.location,
        },
        sourceId: object.source.id,
      };
  }
}

/** How the open preview `target` is reached: its id and, for a file or source, where it is read. */
export type PreviewAccess =
  | { kind: "artifact"; id: string }
  | { kind: "workfile"; id: string; path: string }
  | { kind: "source" | "citation"; id: string; dirPath: string };

export function previewAccess(target: string): PreviewAccess {
  const object = PREVIEW_OBJECTS[target];
  if (!object) throw new Error(`no preview object ${target}`);
  if (object.kind === "artifact") return { kind: "artifact", id: object.id };
  if (object.kind === "workfile") {
    return { kind: "workfile", id: object.id, path: object.path };
  }
  return {
    kind: object.kind,
    id: object.id,
    dirPath: virtualSource(object.source).dirPath,
  };
}

/**
 * `web_search` / `web_fetch` from the web-search capability's own factory,
 * loaded the way the turn's tool binder loads it; the provider and citation
 * registry are never called.
 */
async function webSearchTools(): Promise<StructuredToolInterface[]> {
  const load = loadBuiltinCapabilityModule("@sourceweft/builtin-tool-web-search");
  if (!load) throw new Error("the web-search capability is not built in");
  const capability = (await load()) as {
    createCapabilityAgentTools(input: unknown): {
      tools: { tool: StructuredToolInterface }[];
    };
  };
  const result = capability.createCapabilityAgentTools({
    context: { isToolDenied: () => false, webAccessEnabled: true },
    services: { webProvider: {} as never, citationRegistry: {} as never },
  });
  return result.tools.map((entry) => entry.tool);
}

/**
 * `publish_artifact` from the capability's own factory, loaded the way the
 * turn's tool binder loads it; the services are never called.
 */
async function artifactTools(prepared: PreparedThreadTurn): Promise<{
  tools: StructuredToolInterface[];
  promptProviders: ArtifactToolRuntimePromptProvider[];
}> {
  const load = loadBuiltinCapabilityModule(
    "@sourceweft/builtin-tool-publish-artifact",
  );
  if (!load) throw new Error("the publish-artifact capability is not built in");
  const capability = (await load()) as {
    createCapabilityAgentTools(input: unknown): {
      tools: { tool: StructuredToolInterface }[];
      promptProviders?: ArtifactToolRuntimePromptProvider[];
    };
  };
  const never = async () => {
    throw new Error("the on-screen evaluation never runs a tool");
  };
  const result = capability.createCapabilityAgentTools({
    context: {
      teamId: prepared.workspace.organizationId,
      workspaceId: prepared.workspace.id,
      threadId: prepared.thread.id,
      userId: prepared.userId,
      userMessageId: prepared.userMessage.id,
      traceId: prepared.runTraceId,
      runtimeTools: prepared.runtimeTools,
      turnState: prepared.turnState,
      isToolDenied: (name: string) => isToolDenied(prepared, name),
      shouldBindAgentTool: (name: string) =>
        shouldBindAgentTool({ prepared, toolName: name }),
    },
    services: {
      artifacts: { publishArtifact: never },
      storage: {},
      filesystem: { readRaw: never },
      sandbox: { downloadCurrentFile: never },
      modelGateway: {},
    },
  });
  const tools = result.tools.map((entry) => entry.tool);
  if (!tools.some((bound) => bound.name === "publish_artifact")) {
    throw new Error("publish_artifact was not bound");
  }
  return { tools, promptProviders: result.promptProviders ?? [] };
}

function sandboxTools(): StructuredToolInterface[] {
  const never = async () => {
    throw new Error("the on-screen evaluation never runs a tool");
  };
  return [
    tool(never, {
      name: PREPARE_SANDBOX_TOOL_NAME,
      description: sandboxToolDescriptions.prepareSandboxWorkspace,
      schema: prepareSandboxWorkspaceSchema,
    }),
    tool(never, {
      name: COLLECT_SANDBOX_OUTPUTS_TOOL_NAME,
      description: sandboxToolDescriptions.collectSandboxOutputs,
      schema: collectSandboxOutputsSchema,
    }),
  ];
}

/**
 * Builds the case's turn and runs the production agent against a recording
 * model. Returns the first (and only) model request.
 */
export async function assembleFirstRequest(
  evalCase: OnScreenEvalCase,
): Promise<AssembledRequest> {
  const viewing = resolveFakeViewing(evalCase);
  if (evalCase.onScreen.viewing && !viewing) {
    throw new Error(`${evalCase.id}: preview id does not resolve`);
  }
  const fakeSources = [...(evalCase.context.sources ?? [])];
  const openSource = viewing?.sourceId
    ? previewSource(PREVIEW_OBJECTS[evalCase.onScreen.viewing!.id]!)
    : null;
  if (openSource && !fakeSources.some((s) => s.id === openSource.id)) {
    fakeSources.push({ ...openSource, selected: false });
  }
  const allSources = fakeSources.map(virtualSource);
  const selectedIds = fakeSources
    .filter((source) => source.selected !== false)
    .map((source) => source.id);
  const visibleSources = allSources.filter((source) =>
    selectedIds.includes(source.sourceId),
  );
  const sourceIds = [
    ...selectedIds,
    ...(viewing?.sourceId && !selectedIds.includes(viewing.sourceId)
      ? [viewing.sourceId]
      : []),
  ];

  // A page attached with the message reaches the model the production way.
  const agentMessageContent = appendWebPagesToAgentContent(
    evalCase.message,
    createWebPageParts(evalCase.context.webPages ?? []),
  );

  const prepared = createPreparedThreadTurn({
    thread: { id: `thread_eval_${evalCase.id}` },
    messageContent: evalCase.message,
    agentMessageContent,
    selectedSourceIds: selectedIds,
    sourceIds,
    sourceScope: {
      requestedSourceIds: selectedIds,
      effectiveSourceIds: selectedIds,
      selectedDirectoryIds: [],
      expandedDescendantSourceIds: [],
    },
    webAccessEnabled: true,
    timezone: EVAL_TIMEZONE[evalCase.lang],
    // The production chat model (DeepSeek V4.1 Flash) reads no images.
    chatProfile: { gatewayConfigId: null, configJson: {} },
    // The side panel as the chat request's `onScreenSchema` parses it (the
    // page title normalised); `onScreenPromptInputForTurn` below then maps
    // its title into the prompt the production way.
    onScreen: {
      viewing,
      sidePanel: onScreenSchema.parse(evalCase.onScreen).sidePanel ?? null,
    },
  });
  // The person's own private, attended, top-level chat with no browser
  // selected: what the side panel is.
  const browserTurn = createBrowserTurn({ eligible: true });

  const onScreen = await onScreenPromptInputForTurn(
    { prepared, browserTurn, visibleSources, selectedSourcesOmitted: 0 },
    {
      listVirtualFsSources: async ({ sourceIds: ids }) =>
        allSources.filter((source) => ids.includes(source.sourceId)),
    },
  );

  const owner = {
    userId: prepared.userId,
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
  };
  const webTools = await webSearchTools();
  const artifacts = await artifactTools(prepared);
  const openArtifact =
    viewing?.context.kind === "artifact" ? viewing.context : null;
  const tools: StructuredToolInterface[] = [
    ...webTools,
    ...createMemoryAgentTools(
      { ...owner, sourceMessageId: prepared.userMessage.id, fromByok: false },
      { autoSave: true },
    ),
    ...createChatHistoryAgentTools(owner),
    ...sandboxTools(),
    ...artifacts.tools,
    ...(currentPageReadToolsForTurn(
      prepared,
      browserTurn,
    ) as StructuredToolInterface[]),
  ];

  const runtimePrompt = buildAgentRuntimeContext({
    availableWebTools: webTools.map((webTool) => webTool.name),
    availableArtifactTools: artifacts.tools.map((bound) => bound.name),
    artifactToolRuntimePromptProviders: artifacts.promptProviders,
    turnState: prepared.turnState,
    runtimeTools: prepared.runtimeTools,
    // Production lists the thread's recent ready artifacts; the open one is
    // among them (the eval has no other).
    publishedArtifacts: openArtifact
      ? [
          {
            id: openArtifact.id,
            title: openArtifact.title,
            artifactType: openArtifact.type ?? "html",
          },
        ]
      : [],
    toolRuntimePromptProviders: [
      () =>
        buildSandboxRuntimePrompt({
          prepareToolAvailable: true,
          executeAvailable: true,
          collectToolAvailable: true,
          pathPolicy: SANDBOX_PATH_POLICY,
        }),
    ],
    timezone: prepared.timezone,
    selectedSources: visibleSources,
    selectedSourcesOmitted: 0,
    userMemories: [],
    onScreen,
  });

  const backend = new NonExecutingSandboxBackend();
  const filesystemMounts = filesystemMountsForPrompt({
    filesystemBackend: {
      filesystemMounts: createDefaultFilesystemMounts({ skillsEnabled: false }),
      localFiles: false,
    } as FilesystemBackend,
    sandboxRuntime: { pathPolicy: SANDBOX_PATH_POLICY } as never,
  });
  const model = new RecordingModel();
  const inheritable = filterInheritableAgentTools(tools);
  const childMiddleware = (
    subagentType: string,
  ): ReturnType<typeof createSourceWeftSubagentMiddlewareStack> =>
    createSourceWeftSubagentMiddlewareStack({
      askUser: true,
      backend,
      chatProfileConfig: {},
      model,
      toolObservabilityContext: {
        userMessageId: prepared.userMessage.id,
        subagentType,
      },
    } as Parameters<typeof createSourceWeftSubagentMiddlewareStack>[0]);
  const agent = await createThreadAgent({
    model,
    modelAlias: prepared.modelAlias,
    tools,
    subagents: [
      createGeneralPurposeSubagent({
        availableTools: inheritable,
        interruptOn: {},
        middleware: childMiddleware("general-purpose"),
      }),
      createExploreSubagent({
        availableTools: inheritable,
        backend,
        middleware: childMiddleware("explore"),
      }),
      createPlanSubagent({
        availableTools: inheritable,
        backend,
        middleware: childMiddleware("plan"),
      }),
    ],
    backend,
    filesystemMounts,
    runtimePrompt,
    chatProfileConfig: {},
    memoryEligible: true,
    browserBound: false,
    currentPageVisible: true,
    // Only the step budget's turn identity: no trace, so nothing is recorded.
    toolObservabilityContext: { userMessageId: prepared.userMessage.id },
    checkpointer: new MemorySaver(),
  });

  const history = (evalCase.context.history ?? []).map((turn) =>
    turn.role === "user"
      ? new HumanMessage(turn.text)
      : new AIMessage(turn.text),
  );
  await agent.invoke(
    { messages: [...history, new HumanMessage(agentMessageContent)] },
    { configurable: { thread_id: `on_screen_eval_${evalCase.id}` } },
  );
  const [messages] = model.requests;
  if (!messages) throw new Error(`${evalCase.id}: the model was not called`);
  return {
    messages,
    tools: model.boundTools,
    toolOptions: model.boundOptions,
    toolDefinitions: model.boundTools.map((bound) =>
      convertToOpenAITool(bound as never),
    ),
    pageRead: prepared.pageReadBinding ?? { bound: false, wants: [] },
  };
}

export function messageText(message: BaseMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((block) =>
      typeof block === "object" && block && "text" in block
        ? String(block.text)
        : "",
    )
    .join("\n");
}
