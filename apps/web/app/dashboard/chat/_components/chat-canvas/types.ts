import type { PendingWebPage } from "../../../../../lib/pending-web-pages";
import { type AgentToolName } from "@sourceweft/agent-tool-registry";
import {
  type ChatInputImage,
  type ChatMessageImagePart,
  type ListCapabilityCatalogResponse,
  type SkillOption,
  type ToolApprovalResume,
  type SkillCommand,
  type ThreadCommandRequest,
  type ThreadInvocationRequest,
} from "@sourceweft/sdk";
import type { ToolConfirmationRequest } from "@sourceweft/contracts";

export type { ChatMessageImagePart };

// The artifact record shapes are the shared UI contract now: capability
// packages render these surfaces, so their vocabulary cannot live in the app.
export type {
  ArtifactPreviewRecord,
  ArtifactStatusSnapshot,
  ToolCallView,
} from "@sourceweft/contracts/artifact-ui";

export type ChatSendInput = {
  content: string;
  skillIds?: string[];
  images?: ChatInputImage[];
  /** Waiting web pages this message carries, and where they wait. */
  webPages?: PendingWebPage[];
  webPagesKey?: string;
  mentionedSourceIds?: string[];
  tools?: ChatToolsSelection;
  command?: ThreadCommandRequest;
  invocation?: ThreadInvocationRequest;
};

export type CapabilityCatalog = ListCapabilityCatalogResponse;

export type ToolConfirmationInterventionSignal = {
  id: string;
  assistantMessageId?: string | null;
  liveConfirmations?: LiveToolConfirmation[];
  runKey: string;
  threadRunId?: string | null;
};

export type LiveToolConfirmation = {
  confirmation: ToolConfirmationRequest;
  toolCall: ToolCallRecord;
};

export type ToolConfirmationResolution = {
  confirmationId: string;
  decision: "approve" | "reject";
  resume?: ToolApprovalResume | null;
  expired?: boolean;
  stale?: boolean;
  stopped?: boolean;
};

export type MessageVersion = {
  id: string;
  renderKey?: string;
  createdAt?: string;
  content: string;
  contentJson?: Record<string, unknown>;
  command?: ThreadCommandRequest;
  invocation?: ThreadInvocationRequest;
  citations?: CitationRecord[];
  availableCitations?: CitationRecord[];
  isError?: boolean;
  isCancelled?: boolean;
  error?: string | null;
  errorCode?: string | null;
  finishReason?: string;
  isTextPaused?: boolean;
  isTextInterrupted?: boolean;
  metadata?: Record<string, unknown>;
  mentionedSourceIds?: string[];
  effectiveMentionedSourceIds?: string[];
  sourceIds?: string[];
  effectiveSourceIds?: string[];
  sourceAssistantMessageId?: string | null;
  sourceUserMessageId?: string | null;
  toolCalls?: ToolCallRecord[];
  thinkingSteps?: ThinkingStepRecord[];
  renderBlocks?: MessageRenderBlock[];
  modelReasoning?: string;
  modelReasoningSegments?: ModelReasoningSegmentRecord[];
  traceEvents?: ReasoningTraceEventRecord[];
  traceParts?: TracePartRecord[];
  threadRun?: {
    id?: string;
    assistantMessageId?: string | null;
    idempotencyKey?: string;
    status?: string;
    mode?: "send" | "refresh" | "edit" | "resume";
    approvalRequestedAt?: string | null;
    approvalExpiresAt?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
    durationMs?: number | null;
  };
};

export type AssistantVersionIndexEntry = {
  branchIndex: number;
  groupId: string;
  version: MessageVersion;
};

export type ThinkingEffort = "minimal" | "low" | "medium" | "high" | "xhigh";
export type ThinkingMode = "auto" | "off" | "effort";

export type PromptThinkingSettings = {
  mode: ThinkingMode;
  effort: ThinkingEffort;
};

export type PromptThinkingCapabilities = {
  supportsThinking: boolean;
  supportedParameters?: string[];
  supportedEfforts?: ThinkingEffort[];
  reasoning?: boolean;
  reasoningEffort?: boolean;
  includeReasoning?: boolean;
  supportSources?: string[];
  imageGeneration?: ImageModelCapabilities;
};

export type ImageAspectRatio =
  | "auto"
  | "1:1"
  | "2:3"
  | "3:2"
  | "3:4"
  | "4:3"
  | "4:5"
  | "5:4"
  | "9:16"
  | "16:9"
  | "21:9"
  | "1:4"
  | "4:1"
  | "1:8"
  | "8:1";
export type ImageQuality = "auto" | "low" | "standard" | "higher" | "highest";
export type ImageStyle = "auto" | "ghibli" | "pixar" | "cartoon" | "pixel";

export type ImageModelCapabilities = {
  supported: boolean;
  provider?: string;
  controls?: {
    aspectRatio?: { values: ImageAspectRatio[] };
    quality?: { values: ImageQuality[] };
    style?: { values: ImageStyle[] };
  };
};

export type ChatToolSelection = {
  enabled?: boolean;
  connectorId?: string;
  [key: string]: unknown;
};

export type ChatToolName = AgentToolName;

export type ChatToolsSelection = Record<
  string,
  ChatToolSelection | string[] | undefined
> & {
  invokedSkillIds?: string[];
  skillRuntimeConfig?: Record<string, Record<string, unknown>>;
  mcp?: ChatToolSelection & {
    installIds?: string[];
    toolIds?: string[];
  };
};

export type ChatSkillItem = {
  id: string;
  workspaceSkillId?: string;
  catalogId: string;
  slug: string;
  name: string;
  displayName: string;
  description: string;
  sourceType:
    "builtin" | "workspace_custom" | "team_custom" | "registry_github";
  version: string;
  enabled?: boolean;
  hasReadme: boolean;
  logo?: import("@sourceweft/contracts").SkillLogo;
  capabilities?: { required?: string[]; optional?: string[] };
  models?: { chat?: string; image?: string; vision?: string };
  commands?: SkillCommand[];
  tools?: string[];
  options?: SkillOption[];
  slash?: boolean;
  slashConfig?: { enabled?: boolean };
  defaultConfig?: Record<string, unknown>;
  defaultEnabled?: boolean;
  /**
   * Registry skills only: `executable` means the bundle ships runnable scripts.
   * The row shows it so a person can tell which installed skills bring code
   * that runs in the sandbox, not just instructions.
   */
  registryCapability?: "prompt-only" | "executable";
  /** Set when the chat agent installed this skill on its own initiative. */
  installedVia?: "agent";
  /** Set when the install is pinned behind the skill's published current version. */
  updateAvailable?: true;
};

export type CitationRecord = {
  fileReference?: import("@sourceweft/contracts").FileReference;
  citation: string;
  sourceId: string | null;
  sourceTitle?: string;
  documentId: string | null;
  chunkId: string;
  chunkNo?: number;
  score: number;
  excerpt: string;
  content?: string;
  externalUri?: string;
  /** Whether the answer's claim is backed by a passage of the cited content. */
  support?: "strong" | "weak";
  /** Supporting passage as offsets into the cited chunk's content. */
  startChar?: number;
  endChar?: number;
  /** The passage at the offsets, to detect a chunk that changed since. */
  spanText?: string;
};

/**
 * Which agent produced a tool call. Mirrors the backend `ToolProducer`
 * (threads/turn/types.ts). `main` is left implicit (absent); `subagent` tags a
 * `task` delegate's tool call with the parent task id so the UI can group all of
 * one delegate's calls — parallel and interleaved included — under a single
 * Agent card. Populated only when sub-graph streaming is on server-side.
 */
export type ToolProducer = {
  kind: "main" | "subagent";
  subagentType?: string;
  taskCallId?: string;
};

export type ToolCallRecord = {
  mcpDisplay?: { serverName: string; toolName: string };
  id: string;
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
  latencyMs: number | null;
  status: "running" | "approval_requested" | "completed" | "error";
  error: string | null;
  sequence?: number;
  approvalState?: "approved" | "rejected";
  approvalConfirmationId?: string;
  producer?: ToolProducer;
};

export type MessageRenderBlock =
  | {
      id: string;
      placement?: "inline" | "terminal";
      type: "text";
      text: string;
    }
  | {
      durationMs?: number;
      id: string;
      placement?: "inline" | "terminal";
      text: string;
      type: "reasoning";
    }
  | {
      id: string;
      placement?: "inline" | "terminal";
      type: "tool";
      toolCallId: string;
    }
  | {
      artifactId: string;
      artifactVersionId: string;
      id: string;
      placement: "terminal";
      producer: {
        kind: "main" | "subagent";
        subagentType?: string;
      };
      sequence: number;
      sourceToolCallId: string;
      threadRunId: string;
      type: "artifact_output";
    };

export type ThinkingStepRecord = {
  id: string;
  kind?: "log" | "state" | "verification" | "reasoning_summary";
  title: string;
  status: "pending" | "in_progress" | "completed";
  items: string[];
  sequence?: number;
  description?: string | null;
  detail?: string | null;
  metadata?: Record<string, unknown>;
};

export type ModelReasoningSegmentRecord = {
  id: string;
  /**
   * Empty for a structural segment: persisted segments and `/messages` carry
   * no text since Issue #333. The visible reasoning text lives in the
   * reasoning render blocks.
   */
  text: string;
  sequence?: number;
  durationMs?: number;
  phase?: "initial" | "after_tool";
  toolCallId?: string;
  tool?: string;
};

export type ReasoningTraceEventRecord =
  | {
      type: "reasoning";
      id: string;
      displayOrder?: number;
      itemId?: string;
      sequence?: number;
      reasoning?: string;
      segment: ModelReasoningSegmentRecord;
    }
  | {
      type: "tool-call";
      id: string;
      displayOrder?: number;
      itemId?: string;
      sequence?: number;
      eventType?: string;
      tool?: string;
      toolCall?: ToolCallRecord;
      payload?: Record<string, unknown>;
    }
  | {
      type: "thinking-step";
      id: string;
      displayOrder?: number;
      itemId?: string;
      sequence?: number;
      step: ThinkingStepRecord;
    };

export type TracePartRecord =
  | {
      id: string;
      kind: "reasoning";
      order: number;
      createdAt: string;
      updatedAt: string;
      /**
       * Empty for a structural part (persisted parts carry no text since
       * Issue #333); the visible text lives in the reasoning render blocks.
       */
      text: string;
      phase?: "initial" | "after_tool";
      toolCallId?: string;
      tool?: string;
      durationMs?: number;
    }
  | {
      id: string;
      kind: "tool";
      order: number;
      createdAt: string;
      updatedAt: string;
      toolCallId: string;
      tool: string;
      status: ToolCallRecord["status"];
      /**
       * Legacy only. Trace parts are structural: the single copy of a tool
       * call's input lives on `toolCalls[toolCallId].input`. Rows written
       * before Issue #333 may still carry an inline copy.
       */
      input?: Record<string, unknown>;
      output?: unknown;
      error?: string | null;
      latencyMs?: number | null;
      title?: string;
      approvalState?: ToolCallRecord["approvalState"];
      approvalConfirmationId?: string;
      mcpDisplay?: ToolCallRecord["mcpDisplay"];
      producer?: ToolProducer;
    }
  | {
      id: string;
      kind: "step";
      order: number;
      createdAt: string;
      updatedAt: string;
      title: string;
      status: ThinkingStepRecord["status"];
      items: string[];
      metadata?: Record<string, unknown>;
    };

export type VersionedMessageGroup = {
  groupId: string;
  turnId?: string;
  role: "user" | "assistant";
  versions: MessageVersion[];
  latestVersionId: string;
};
