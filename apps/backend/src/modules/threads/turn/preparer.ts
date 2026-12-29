import { readAgentRunStop } from "@sourceweft/contracts";
import { loadThreadSourceSelection } from "../source-selection-service";
import {
  resolveTurnSourceSelection,
  selectedSourceAnchors,
} from "../source-selection";
import type {
  ChatInputWebPage,
  ChatMessageWebPagePart,
} from "@sourceweft/contracts";
import { extractImagePartsFromContentJson } from "./message-image-parts";
import {
  appendWebPagesToAgentContent,
  createWebPageParts,
  extractWebPagePartsFromContentJson,
} from "./message-web-page-parts";
import { readContinuationRenderBlocks } from "./render-blocks";
import { normalizeAssistantCitations } from "../agent/turn/citations";
import { randomUUID } from "node:crypto";
import { beginReasoningRun } from "./reasoning-state";
import sharp from "sharp";
import type { LlmExecutionConfig } from "../../content/model-gateway-audit";
import type { ContentBillingPort } from "../../content/billing-port";
import type { MessageRecord } from "../../content/types";
import type { MeterUsageFn } from "../../../shared/model-gateway/billing/settle";
import {
  isReservedMemoryProfileAlias,
  MEMORY_PROFILE_ALIAS,
} from "../../../shared/model-gateway/memory-profile";
import { ContentError } from "../../content/errors";
import { contentByokService } from "../../byok";
import { dedupeSourceIds } from "../../sources/source-ids";
import { requireContentWorkspace } from "../../workspace/guards";
import type { SelectableInvocationRegistry } from "../../invocations/registry";
import {
  findThreadRecord,
  updateThreadModelSettingsRecord,
} from "../thread/repository";
import { assertTurnAllowedInThread } from "../thread/host-owned";
import {
  applyPersonaToolAllowlist,
  applyUnattendedToolPolicy,
  resolvePersona,
  type AgentCitation,
} from "../agent";
import {
  createMessageRecord,
  findMessageRecord,
  listMessageRecordsByThread,
  updateMessageMetadataRecord,
  persistMessageProjection,
} from "../message-repository";
import {
  appendAgentRunOrigin,
  collectRefreshAgentRunOrigins,
  readAgentRunOrigins,
} from "./agent-run-origins";
import {
  normalizeThreadModelSettings,
  applyResolvedThreadModelSettings,
  pruneUnavailableThreadModelAliases,
  resolveThreadModelSettingsSnapshots,
  validateThreadModelSettings,
  MODEL_KIND_BY_THREAD_KIND,
  type ThreadModelKind,
  type ThreadModelSettings,
} from "../model-settings";
import {
  collapseSupersededMessages,
  filterMessagesBeforeEditAnchor,
  isContextExcludedMessage,
  resolveAgentCheckpointMetadata,
} from "./context";
import {
  buildExistingVisionFallback,
  buildVisionFallback,
  buildVisionFallbackDescriptionPrompt,
  buildVisionFallbackIdempotencyKey,
  buildVisionFallbackPreflightBilling,
  buildVisionFallbackReferenceId,
  CHAT_VISION_FALLBACK_OPERATION,
  PREFLIGHT_VISION_FALLBACK_SEQUENCE,
  type VisionFallbackBillingItem,
} from "./vision-fallback";
import {
  resolveActiveChatProfileByAlias,
  resolveThreadChatProfile,
} from "./model-resolution";
import { assertSourcesExist } from "./source-validation";
import {
  lastToolCommandMarker,
  markerSourceIds,
  markerSourceTitles,
  parsePromptMarkers,
} from "./thread-command-markers";
import {
  buildCommandAugmentedText,
  buildThreadCommandMetadata,
} from "./thread-command-render";
import { resolveRequestedThreadProfileAlias } from "./requested-profile-alias";
import {
  buildDefaultTurnInvocationRegistry,
  buildInvocationAugmentedText,
  buildTurnInvocationRegistry,
  resolveThreadInvocation,
} from "./thread-invocation";
import {
  parseRequestedCommand,
  resolveThreadCommand,
  resolveToolCommandName,
} from "./thread-command";
import {
  applyCapabilityToolOptionDefaults,
  mergeSelectedSkillRuntimeTools,
  mergeCommandTools,
  mergeInvocationTools,
  resolveMarkerToolSelection,
  resolveToolPermissions,
} from "./thread-command-tools";
import type { PreparedThreadTurn, StreamThreadEventInput } from "./types";
import type { OnScreen } from "@sourceweft/contracts/on-screen";
import {
  resolveSourceIdsByTitles,
  resolveSourceTreeScope,
} from "../../sources/service";
import type { EnabledSkillDescriptor } from "../../skills/types";
import {
  resolveSelectedSkills,
  normalizeSkillIds,
} from "../../skills/selection";
import { runTurnPreflights } from "./turn-preflight";
import {
  buildChatImageStorageKey,
  downloadChatImageObject,
  getContentStorageBucketName,
  uploadChatImageObject,
} from "../../sources/storage";
import {
  buildEffectiveToolsSelection,
  buildRuntimeTools,
  buildTurnOptionsSnapshot,
  readSkillRuntimeConfig,
  resolveTurnToolSelections,
  resolveWebSearchEnabled,
} from "./tool-selection";
import type {
  AgentMultimodalContentPart,
  ChatInputImage,
  ChatMessageImagePart,
  MessageContentJson,
  PreflightBillingTrace,
  ThinkingStepTrace,
  ThreadToolsSelection,
  TraceContinuationMetadata,
} from "./types";
import { normalizeTraceParts } from "./trace-parts";
import {
  listCapabilityTools,
  resolveCapabilitySkillRuntimeWorkflow,
} from "./capability-command-workflows";
import { resolveSelectedSkillRuntimeContract } from "./active-skill-runtime";
import { resolveViewing } from "../../on-screen-context/viewing";
import { normalizeInvokedSkillIds } from "./invoked-skills";
import { toObjectRecord } from "../../../shared/records";

const CHAT_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_CHAT_IMAGE_COUNT = 8;

const MAX_CHAT_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;
const VISION_FALLBACK_DESCRIPTION_OPERATION = "vision.describe";
const PREFLIGHT_VISION_CAPABILITY_SEQUENCE = -2;

const THREAD_MODEL_KINDS = Object.keys(
  MODEL_KIND_BY_THREAD_KIND,
) as readonly ThreadModelKind[];

/**
 * Model kinds a single request may override the profile of. Listed by model
 * kind rather than by capability: the request carries one image override and
 * one vision override no matter how many tools consume them.
 */
const REQUESTABLE_THREAD_MODEL_KINDS = ["image", "vision"] as const;
type RequestableThreadModelKind =
  (typeof REQUESTABLE_THREAD_MODEL_KINDS)[number];

function resolveInvocationSkillId(input: {
  enabledSkills: readonly EnabledSkillDescriptor[];
  invocation: ReturnType<typeof resolveThreadInvocation>;
}) {
  const sourceRef = input.invocation?.sourceRef;
  if (sourceRef?.kind !== "skill_command") {
    return undefined;
  }
  return input.enabledSkills.find((skill) => skill.name === sourceRef.skillSlug)
    ?.workspaceSkillId;
}

async function resolveExistingOverrideUserMessage(input: {
  createdBy: string;
  messageId?: string;
  teamId: string;
  threadId: string;
  workspaceId: string;
}) {
  if (!input.messageId) {
    return null;
  }
  const existing = await findMessageRecord({
    teamId: input.teamId,
    workspaceId: input.workspaceId,
    messageId: input.messageId,
  });
  if (!existing) {
    return null;
  }
  if (
    existing.threadId !== input.threadId ||
    existing.role !== "user" ||
    existing.createdBy !== input.createdBy
  ) {
    throw new ContentError(
      409,
      "MESSAGE_ID_OVERRIDE_CONFLICT",
      "Message id override is already used by another message.",
    );
  }
  return existing;
}

function mergeSkillRuntimeConfig(input: {
  enabledSkills: readonly EnabledSkillDescriptor[];
  tools: StreamThreadEventInput["tools"];
}): EnabledSkillDescriptor[] {
  const runtimeConfig = readSkillRuntimeConfig(input.tools);
  if (Object.keys(runtimeConfig).length === 0) {
    return [...input.enabledSkills];
  }
  return input.enabledSkills.map((skill) => {
    const config =
      runtimeConfig[skill.workspaceSkillId] ??
      runtimeConfig[skill.selectionId ?? ""];
    if (!config) {
      return skill;
    }
    const defaultConfig =
      skill.defaultConfig && typeof skill.defaultConfig === "object"
        ? skill.defaultConfig
        : {};
    const currentConfig =
      defaultConfig.config &&
      typeof defaultConfig.config === "object" &&
      !Array.isArray(defaultConfig.config)
        ? (defaultConfig.config as Record<string, unknown>)
        : {};
    return {
      ...skill,
      defaultConfig: {
        ...defaultConfig,
        config: {
          ...currentConfig,
          ...config,
        },
      },
    };
  });
}

function getTraceSequence(value: unknown) {
  const sequence = toObjectRecord(value)?.sequence;
  return typeof sequence === "number" && Number.isFinite(sequence)
    ? sequence
    : null;
}

function resolveTraceContinuationMetadata(
  assistantMessage: MessageRecord | null,
): TraceContinuationMetadata | null {
  if (!assistantMessage) {
    return null;
  }

  const metadata = assistantMessage.metadata;
  const traceParts = normalizeTraceParts(metadata.traceParts);
  const traceGroups = [
    ...(Array.isArray(metadata.traceEvents) ? metadata.traceEvents : []),
    ...(Array.isArray(metadata.reasoningSegments)
      ? metadata.reasoningSegments
      : []),
    ...(Array.isArray(metadata.thinkingSteps) ? metadata.thinkingSteps : []),
    ...(Array.isArray(metadata.toolCalls) ? metadata.toolCalls : []),
  ];
  let maxSequence = 0;
  for (const item of traceGroups) {
    const sequence = getTraceSequence(item);
    if (sequence !== null) {
      maxSequence = Math.max(maxSequence, sequence);
    }
  }
  for (const part of traceParts) {
    const partSequence = getTraceSequence(part);
    if (partSequence !== null) {
      maxSequence = Math.max(maxSequence, partSequence);
    }
  }

  const toolSequenceById: Record<string, number> = {};
  if (Array.isArray(metadata.toolCalls)) {
    for (const toolCall of metadata.toolCalls) {
      const record = toObjectRecord(toolCall);
      const id = record?.id;
      const sequence = getTraceSequence(record);
      if (typeof id === "string" && id.length > 0 && sequence !== null) {
        toolSequenceById[id] = sequence;
      }
    }
  }

  const renderBlocks = readContinuationRenderBlocks(metadata.renderBlocks);
  const citations = readContinuationCitations(metadata.retrieval);
  const citedCitationKeys = normalizeAssistantCitations({
    assistantText: assistantMessage.content,
    citations,
  }).citations.map((citation) => citation.citation);
  return maxSequence > 0 ||
    Object.keys(toolSequenceById).length > 0 ||
    traceParts.length > 0 ||
    renderBlocks.length > 0 ||
    citations.length > 0
    ? {
        maxSequence,
        toolSequenceById,
        traceParts,
        ...(renderBlocks.length > 0 ? { renderBlocks } : {}),
        ...(citations.length > 0 ? { citations, citedCitationKeys } : {}),
      }
    : null;
}

/**
 * The registry a paused turn left on its message. A paused turn finalizes
 * with no used citations, so the available list is the registry.
 */
function readContinuationCitations(value: unknown): AgentCitation[] {
  const retrieval = toObjectRecord(value);
  const list = Array.isArray(retrieval?.availableCitations)
    ? retrieval.availableCitations
    : Array.isArray(retrieval?.citations)
      ? retrieval.citations
      : [];
  return list.filter((item): item is AgentCitation => {
    const record = toObjectRecord(item);
    return (
      typeof record?.citation === "string" && typeof record.chunkId === "string"
    );
  });
}

function chatProfileSupportsImageInput(input: {
  chatProfile: Awaited<ReturnType<typeof resolveActiveChatProfileByAlias>>;
}) {
  const configJson =
    input.chatProfile.configJson &&
    typeof input.chatProfile.configJson === "object"
      ? (input.chatProfile.configJson as Record<string, unknown>)
      : {};
  return configJson.supportsImageInput === true;
}

function buildMessageImageUrl(input: {
  workspaceId: string;
  messageId: string;
  imageId: string;
}) {
  return `/v1/workspaces/${encodeURIComponent(input.workspaceId)}/messages/${encodeURIComponent(input.messageId)}/images/${encodeURIComponent(input.imageId)}/file`;
}

function dataUrlToImageBuffer(input: ChatInputImage) {
  const match = input.dataUrl.match(
    /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.*)$/i,
  );
  if (!match) {
    throw new ContentError(
      400,
      "CHAT_IMAGE_INVALID_DATA_URL",
      "Image attachments must be base64 data URLs",
    );
  }

  const mimeType =
    match[1]?.toLowerCase() === "image/jpg"
      ? "image/jpeg"
      : (match[1]?.toLowerCase() ?? "");
  if (!CHAT_IMAGE_MIME_TYPES.has(mimeType)) {
    throw new ContentError(
      400,
      "CHAT_IMAGE_UNSUPPORTED_TYPE",
      "Only PNG, JPEG, WebP, and GIF images are supported",
    );
  }

  const body = Buffer.from(match[2] ?? "", "base64");
  if (body.length === 0) {
    throw new ContentError(
      400,
      "CHAT_IMAGE_EMPTY",
      "Image attachment is empty",
    );
  }
  if (body.length > MAX_CHAT_IMAGE_SIZE_BYTES) {
    throw new ContentError(
      400,
      "CHAT_IMAGE_TOO_LARGE",
      "Images must be 10MB or smaller",
    );
  }

  return { body, mimeType };
}

async function readImageDimensions(
  body: Buffer,
  fallback?: { width?: number; height?: number },
) {
  try {
    const metadata = await sharp(body, { animated: false }).metadata();
    return {
      width: metadata.width ?? fallback?.width ?? null,
      height: metadata.height ?? fallback?.height ?? null,
    };
  } catch {
    return {
      width: fallback?.width ?? null,
      height: fallback?.height ?? null,
    };
  }
}

function sanitizeImageFileName(value: string | undefined, index: number) {
  const fallback = `image-${index + 1}`;
  const trimmed = value?.trim() || fallback;
  return trimmed.slice(0, 255);
}

async function saveChatInputImages(input: {
  workspaceId: string;
  messageId: string;
  images?: ChatInputImage[];
}): Promise<Array<{ part: ChatMessageImagePart; dataUrl: string }>> {
  const images = (input.images ?? []).slice(0, MAX_CHAT_IMAGE_COUNT);
  const bucket = getContentStorageBucketName();
  const saved: Array<{ part: ChatMessageImagePart; dataUrl: string }> = [];

  for (const [index, image] of images.entries()) {
    const { body, mimeType } = dataUrlToImageBuffer(image);
    const imageId = randomUUID();
    const fileName = sanitizeImageFileName(image.fileName, index);
    const dimensions = await readImageDimensions(body, {
      width: image.width,
      height: image.height,
    });
    const storageKey = buildChatImageStorageKey({
      workspaceId: input.workspaceId,
      messageId: input.messageId,
      imageId,
      fileName,
    });

    await uploadChatImageObject({
      key: storageKey,
      body,
      contentType: mimeType,
    });

    saved.push({
      dataUrl: `data:${mimeType};base64,${body.toString("base64")}`,
      part: {
        type: "image",
        id: imageId,
        fileName,
        mimeType,
        sizeBytes: image.sizeBytes ?? body.length,
        width: dimensions.width,
        height: dimensions.height,
        storageBucket: bucket,
        storageKey,
        url: buildMessageImageUrl({
          workspaceId: input.workspaceId,
          messageId: input.messageId,
          imageId,
        }),
      },
    });
  }

  return saved;
}

/**
 * A stored user message is authoritative (a retry replays its request as
 * well); otherwise a submitted list, empty included, replaces the old one.
 */
function resolveTurnWebPageParts(input: {
  existingUserMessage?: { contentJson: unknown } | null;
  webPages?: ChatInputWebPage[];
  existingWebPageParts?: ChatMessageWebPagePart[];
}): ChatMessageWebPagePart[] {
  if (input.existingUserMessage) {
    return extractWebPagePartsFromContentJson(
      input.existingUserMessage.contentJson,
    );
  }
  return input.webPages
    ? createWebPageParts(input.webPages)
    : (input.existingWebPageParts ?? []);
}

function buildMessageContentJson(input: {
  text: string;
  images: ChatMessageImagePart[];
  webPages?: ChatMessageWebPagePart[];
}): MessageContentJson {
  return {
    version: 1,
    parts: [
      ...(input.text.trim().length > 0
        ? [{ type: "text" as const, text: input.text }]
        : []),
      ...input.images,
      ...(input.webPages ?? []),
    ],
  };
}

function shouldRejectEmptyThreadMessage(input: {
  messageContent: string;
  images?: ChatInputImage[];
  existingUserMessageContentJson?: unknown;
  existingImageParts?: ChatMessageImagePart[];
  webPages?: ChatInputWebPage[];
  existingWebPageParts?: ChatMessageWebPagePart[];
}) {
  const hasWebPages =
    (input.webPages?.length ?? 0) > 0 ||
    (input.existingWebPageParts?.length ?? 0) > 0 ||
    extractWebPagePartsFromContentJson(input.existingUserMessageContentJson)
      .length > 0;
  const hasInputImages = (input.images?.length ?? 0) > 0;
  const hasExistingImages =
    extractImagePartsFromContentJson(input.existingUserMessageContentJson)
      .length > 0 || (input.existingImageParts?.length ?? 0) > 0;
  return (
    !input.messageContent &&
    !hasInputImages &&
    !hasExistingImages &&
    !hasWebPages
  );
}

function cloneImagePartsForMessage(input: {
  workspaceId: string;
  messageId: string;
  parts: ChatMessageImagePart[];
}) {
  return input.parts.map((part) => ({
    ...part,
    url: buildMessageImageUrl({
      workspaceId: input.workspaceId,
      messageId: input.messageId,
      imageId: part.id,
    }),
  }));
}

async function hydrateImageParts(
  parts: ChatMessageImagePart[],
): Promise<Array<{ part: ChatMessageImagePart; dataUrl: string }>> {
  const images: Array<{ part: ChatMessageImagePart; dataUrl: string }> = [];
  for (const part of parts.slice(0, MAX_CHAT_IMAGE_COUNT)) {
    const body = await downloadChatImageObject({
      bucket: part.storageBucket,
      key: part.storageKey,
    });
    images.push({
      part,
      dataUrl: `data:${part.mimeType};base64,${body.toString("base64")}`,
    });
  }
  return images;
}

async function buildDirectMultimodalContent(input: {
  text: string;
  images: Array<{ part: ChatMessageImagePart; dataUrl: string }>;
}): Promise<AgentMultimodalContentPart[]> {
  const parts: AgentMultimodalContentPart[] = [
    {
      type: "text",
      text: input.text.trim() || "Please answer using the attached image(s).",
    },
  ];
  for (const image of input.images) {
    parts.push({
      type: "image_url",
      image_url: {
        url: image.dataUrl,
      },
    });
  }
  return parts;
}

function createVisionCapabilityStep(input: {
  chatModelAlias: string;
  imageCount: number;
  sequence: number;
  supported: boolean;
}): ThinkingStepTrace {
  return {
    id: "vision-capability-check",
    kind: "state",
    title: input.supported
      ? "Using chat model vision input"
      : "Checking chat model vision support",
    status: "completed",
    items: [`${input.imageCount} image(s)`],
    sequence: input.sequence,
    description: input.supported
      ? `${input.chatModelAlias} accepts image input directly.`
      : `${input.chatModelAlias} does not advertise image input support.`,
    metadata: {
      imageCount: input.imageCount,
      modelAlias: input.chatModelAlias,
      supportsImageInput: input.supported,
    },
  };
}

export const testExports = {
  assertRequestedChatProfileAllowed,
  buildMessageContentJson,
  resolveTurnWebPageParts,
  shouldRejectEmptyThreadMessage,
  CHAT_VISION_FALLBACK_OPERATION,
  PREFLIGHT_VISION_CAPABILITY_SEQUENCE,
  PREFLIGHT_VISION_FALLBACK_SEQUENCE,
  VISION_FALLBACK_DESCRIPTION_OPERATION,
  buildThreadCommandMetadata,
  buildVisionFallbackDescriptionPrompt,
  buildVisionFallbackIdempotencyKey,
  buildVisionFallbackPreflightBilling,
  buildVisionFallbackReferenceId,
  buildCommandAugmentedText,
  buildInvocationAugmentedText,
  parsePromptMarkers,
  parseRequestedCommand,
  resolveLatestAssistantFinalCheckpoint,
  resolveTraceContinuationMetadata,
  resolveThreadCommand,
  resolveThreadInvocation,
  resolveToolCommandName,
  buildTurnInvocationRegistry,
};

function normalizeSupportedParameters(value: unknown) {
  if (!Array.isArray(value)) {
    return [] as string[];
  }

  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

const REASONING_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;
const DEFAULT_TIMEZONE = "UTC";

function normalizeSupportedEfforts(value: unknown) {
  if (!Array.isArray(value)) {
    return [] as Array<(typeof REASONING_EFFORTS)[number]>;
  }

  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
        .filter((item): item is (typeof REASONING_EFFORTS)[number] =>
          REASONING_EFFORTS.includes(
            item as (typeof REASONING_EFFORTS)[number],
          ),
        ),
    ),
  );
}

function isValidTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function normalizeTimezone(value: unknown) {
  if (typeof value !== "string") {
    return DEFAULT_TIMEZONE;
  }

  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) {
    return DEFAULT_TIMEZONE;
  }

  return isValidTimeZone(trimmed) ? trimmed : DEFAULT_TIMEZONE;
}

async function resolvePreparedByokExecution(input: {
  workspaceId: string;
  userId: string;
  llm: LlmExecutionConfig;
  expectedModelType: "llm" | "image" | "vision";
}): Promise<LlmExecutionConfig> {
  if (input.llm.byokModelId) {
    const resolved = await contentByokService.resolveByokModelExecution({
      workspaceId: input.workspaceId,
      userId: input.userId,
      byokModelId: input.llm.byokModelId,
    });
    if (resolved.modelType !== input.expectedModelType) {
      throw new ContentError(
        400,
        "BYOK_MODEL_TYPE_MISMATCH",
        `BYOK ${input.expectedModelType} execution requires a ${input.expectedModelType} model`,
      );
    }
    return {
      ...input.llm,
      profileAlias: undefined,
      modelAlias: resolved.displayName,
      providerModel: resolved.modelName,
      providerHint: resolved.providerName,
      byokModelId: resolved.byokModelId,
      credentialId: resolved.credentialId,
      byok: {
        provider: resolved.providerName,
        providerKind: resolved.providerKind,
        ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
        apiKey: resolved.apiKey,
        defaultHeaders: resolved.defaultHeaders,
      },
      ...(input.llm.thinking
        ? {
            thinking: {
              ...input.llm.thinking,
            },
          }
        : {}),
    };
  }

  throw new ContentError(
    400,
    "BYOK_MODEL_REQUIRED",
    "BYOK execution requires a saved BYOK model",
  );
}

async function resolvePreparedLlmConfig(input: {
  workspaceId: string;
  userId: string;
  chatProfile: Awaited<ReturnType<typeof resolveActiveChatProfileByAlias>>;
  llm?: LlmExecutionConfig;
}): Promise<LlmExecutionConfig | undefined> {
  if (input.llm?.executionMode === "BYOK") {
    return resolvePreparedByokExecution({
      workspaceId: input.workspaceId,
      userId: input.userId,
      llm: input.llm,
      expectedModelType: "llm",
    });
  }

  const configJson =
    input.chatProfile.configJson &&
    typeof input.chatProfile.configJson === "object"
      ? (input.chatProfile.configJson as Record<string, unknown>)
      : {};
  const supportedParameters = input.llm?.thinking
    ? normalizeSupportedParameters(configJson.supportedParameters)
    : undefined;
  const supportedEfforts = input.llm?.thinking
    ? normalizeSupportedEfforts(configJson.supportedEfforts)
    : undefined;

  return {
    ...input.llm,
    profileAlias: input.llm?.profileAlias ?? input.chatProfile.profileAlias,
    modelAlias: input.llm?.modelAlias ?? input.chatProfile.modelAlias,
    providerModel: input.llm?.providerModel ?? input.chatProfile.modelAlias,
    ...(input.llm?.thinking
      ? {
          thinking: {
            ...input.llm.thinking,
            supportedParameters,
            supportedEfforts,
          },
        }
      : {}),
  };
}

/**
 * Rejects a GLOBAL turn that names the reserved memory-extraction profile.
 *
 * `resolveThreadChatProfile` already hides the alias when resolving, but on the
 * GLOBAL path `resolvePreparedLlmConfig` keeps the client's raw
 * `profileAlias`/`modelAlias`, and the deliverable worker resolves those values
 * directly — so a client asking for `memory-default` on GLOBAL would otherwise
 * run the platform-paid extraction model on a user turn. BYOK turns resolve a
 * saved BYOK model and never touch the global profile, so they are left alone.
 */
function assertRequestedChatProfileAllowed(input: {
  executionMode?: string | null;
  profileAlias?: string | null;
  modelAlias?: string | null;
}): void {
  if (input.executionMode === "BYOK") {
    return;
  }
  if (
    isReservedMemoryProfileAlias(input.profileAlias) ||
    isReservedMemoryProfileAlias(input.modelAlias)
  ) {
    throw new ContentError(
      400,
      "MODEL_PROFILE_ALIAS_INVALID",
      `Model profile alias '${MEMORY_PROFILE_ALIAS}' is not available for chat`,
    );
  }
}

export async function prepareThreadTurn(
  input: StreamThreadEventInput,
  dependencies: {
    billing?: ContentBillingPort;
    invocationRegistry?: SelectableInvocationRegistry;
    /** Test seams for the vision fallback's billing; production uses defaults. */
    meterUsage?: MeterUsageFn;
  } = {},
): Promise<PreparedThreadTurn> {
  const displayMessageContent =
    input.existingUserMessage?.content.trim() ?? input.content.trim();
  const parsedPrompt = parsePromptMarkers(displayMessageContent);
  const messageContent = parsedPrompt.cleanContent;
  if (
    shouldRejectEmptyThreadMessage({
      messageContent: displayMessageContent,
      images: input.images,
      existingUserMessageContentJson: input.existingUserMessage?.contentJson,
      existingImageParts: input.existingImageParts,
      webPages: input.webPages,
      existingWebPageParts: input.existingWebPageParts,
    })
  ) {
    throw new ContentError(
      400,
      "EMPTY_MESSAGE",
      "content, images or webPages is required for thread stream",
    );
  }

  const workspace = await requireContentWorkspace({
    workspaceId: input.workspaceId,
    userId: input.userId,
  });

  let thread = await findThreadRecord({
    threadId: input.threadId,
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
  });

  if (!thread) {
    throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
  }
  // Every client turn (send, edit, regenerate, resume; durable or direct)
  // passes here: a host-owned conversation only runs the host's turns.
  assertTurnAllowedInThread(thread, input);

  if (thread.executionTarget?.kind === "local") {
    const { requireLocalConversationReady } =
      await import("../../devices/availability");
    await requireLocalConversationReady(input);
  }

  const originalThreadSettings = normalizeThreadModelSettings(
    thread.modelSettings,
  );
  const persistedThreadSettings = await pruneUnavailableThreadModelAliases(
    originalThreadSettings,
  );
  const requestedProfileAlias =
    typeof input.llm?.profileAlias === "string"
      ? input.llm.profileAlias.trim()
      : "";
  const requestedModelAlias =
    typeof input.llm?.modelAlias === "string"
      ? input.llm.modelAlias.trim()
      : "";
  const requestedExecutionMode = input.llm?.executionMode;

  assertRequestedChatProfileAllowed({
    executionMode: requestedExecutionMode,
    profileAlias: requestedProfileAlias,
    modelAlias: requestedModelAlias,
  });

  const resolvedChatModel = await resolveThreadChatProfile({
    threadModelSettings: persistedThreadSettings,
    requestedProfileAlias:
      requestedExecutionMode === "BYOK"
        ? undefined
        : requestedProfileAlias || undefined,
    requestedModelAlias:
      requestedExecutionMode === "BYOK"
        ? undefined
        : requestedProfileAlias
          ? undefined
          : requestedModelAlias || undefined,
  });

  const markerMentionedSourceIds = dedupeSourceIds(
    markerSourceIds(parsedPrompt.markers),
  );
  const markerSourceTitleIds = await resolveSourceIdsByTitles({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    titles: markerSourceTitles(parsedPrompt.markers),
  });
  const requestedMentionedSourceIds = dedupeSourceIds([
    ...markerMentionedSourceIds,
    ...markerSourceTitleIds,
    ...(input.mentionedSourceIds ?? []),
  ]);
  const overrideUserMessage = await resolveExistingOverrideUserMessage({
    createdBy: input.userId,
    messageId: input.userMessageIdOverride,
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
  });
  const existingUserMessage = input.existingUserMessage ?? overrideUserMessage;
  const assistantMessageParentId = input.assistantMessageParentId ?? null;
  const messageRecords = await listMessageRecordsByThread({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
  });
  const contextMessageRecords = filterMessagesBeforeEditAnchor({
    anchorUserMessageId: input.contextAnchorUserMessageId,
    messages: messageRecords,
  });

  const persistedSourceSelection = await loadThreadSourceSelection({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
  });
  if (
    input.sourceSelectionRevision !== undefined &&
    input.sourceSelectionRevision !== persistedSourceSelection.revision
  ) {
    throw new ContentError(
      409,
      "SOURCE_SELECTION_CONFLICT",
      "Sources changed in another window. Reload the selection before sending.",
    );
  }
  const selectedSourceIds = resolveTurnSourceSelection(
    input.sourceIds,
    persistedSourceSelection,
  );
  const sourceScope = await resolveSourceTreeScope({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    selectedSourceIds,
  });
  const selectedScopeSourceIds = sourceScope.effectiveSourceIds;
  const viewing = await resolveViewing({
    workspaceId: workspace.id,
    userId: input.userId,
    threadId: thread.id,
    viewing: input.onScreen?.viewing,
  });
  // The open source is readable this turn on top of the selection. It is not
  // a selection: nothing below stores it as one, and it narrows nothing.
  const sourceIds = dedupeSourceIds([
    ...selectedScopeSourceIds,
    ...(viewing?.sourceId ? [viewing.sourceId] : []),
  ]);
  const mentionedSourceIds = selectedSourceAnchors(
    selectedScopeSourceIds,
    requestedMentionedSourceIds,
  );
  const mentionedSourceScope = await resolveSourceTreeScope({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    selectedSourceIds: mentionedSourceIds,
  });
  const effectiveMentionedSourceIds = selectedSourceAnchors(
    selectedScopeSourceIds,
    mentionedSourceScope.effectiveSourceIds,
  );
  const markerToolCommand = lastToolCommandMarker(parsedPrompt.markers);
  const requestedCommand = parseRequestedCommand({
    command: markerToolCommand
      ? {
          arguments: messageContent,
          kind: "tool",
          name: markerToolCommand.value,
          toolName:
            resolveToolCommandName(markerToolCommand.value) ?? undefined,
        }
      : input.command,
  });
  const toolsWithMarkers = resolveMarkerToolSelection(
    parsedPrompt.markers,
    input.tools,
  );
  const selectedSkillIds = normalizeSkillIds(input.tools?.skillIds ?? []);
  const timezone = normalizeTimezone(input.timezone);
  let enabledSkills: EnabledSkillDescriptor[] = await resolveSelectedSkills({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    skillIds: selectedSkillIds,
  });
  enabledSkills = mergeSkillRuntimeConfig({
    enabledSkills,
    tools: toolsWithMarkers,
  });
  const resolvedCommand = await resolveThreadCommand({
    command: requestedCommand,
    enabledSkills,
  });
  const resolvedInvocation = resolveThreadInvocation({
    envelope: input.invocation,
    registry:
      dependencies.invocationRegistry ??
      (await buildDefaultTurnInvocationRegistry({
        enabledSkills,
      })),
    workspaceId: workspace.id,
    userId: input.userId,
  });
  const commandSkillId =
    resolvedCommand?.kind === "skill"
      ? enabledSkills.find(
          (skill) =>
            skill.name ===
            (resolvedCommand.skillSlug ??
              resolvedCommand.name.replace(/^\//, "")),
        )?.workspaceSkillId
      : undefined;
  const invocationSkillId = resolveInvocationSkillId({
    enabledSkills,
    invocation: resolvedInvocation,
  });
  const invokedSkillIds = Array.from(
    new Set([
      // Only an explicit invocation (slash command, invocation chip) makes a
      // skill take over the turn. A checked skill is available — its
      // instructions and tools are offered — but the model decides whether
      // the request calls for it.
      ...normalizeInvokedSkillIds({
        enabledSkills,
        requestedSkillIds: input.tools?.invokedSkillIds,
      }),
      ...(commandSkillId ? [commandSkillId] : []),
      ...(invocationSkillId ? [invocationSkillId] : []),
    ]),
  );
  const skillRuntimeWorkflows = new Map(
    (
      await Promise.all(
        enabledSkills.map(
          async (skill) =>
            [
              skill.name,
              await resolveCapabilitySkillRuntimeWorkflow(skill.name),
            ] as const,
        ),
      )
    ).filter(
      (entry): entry is readonly [string, NonNullable<(typeof entry)[1]>] =>
        entry[1] !== null,
    ),
  );
  const selectedSkillRuntime = resolveSelectedSkillRuntimeContract({
    selectedSkills: enabledSkills,
    command: resolvedCommand,
    invokedSkillIds,
    skillRuntimeWorkflows,
  });
  const toolsWithCommand = mergeCommandTools(toolsWithMarkers, resolvedCommand);
  const toolsWithSelectedSkillRuntime = mergeSelectedSkillRuntimeTools(
    toolsWithCommand,
    selectedSkillRuntime,
  );
  const toolsWithInvocation = mergeInvocationTools(
    toolsWithSelectedSkillRuntime,
    resolvedInvocation,
  );
  const toolsWithCapabilityDefaults = applyCapabilityToolOptionDefaults(
    toolsWithInvocation,
    await listCapabilityTools(),
  );
  // Every capability regularizes its own selection; the pipeline just collects
  // the results keyed by tool name.
  const turnToolSelections = resolveTurnToolSelections(
    toolsWithCapabilityDefaults,
  );
  const imageExecution =
    input.image?.executionMode === "BYOK"
      ? await resolvePreparedByokExecution({
          workspaceId: workspace.id,
          userId: input.userId,
          llm: input.image,
          expectedModelType: "image",
        })
      : input.image;
  const visionExecution =
    input.vision?.executionMode === "BYOK"
      ? await resolvePreparedByokExecution({
          workspaceId: workspace.id,
          userId: input.userId,
          llm: input.vision,
          expectedModelType: "vision",
        })
      : input.vision;

  await assertSourcesExist({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    sourceIds: Array.from(
      new Set([...selectedSourceIds, ...mentionedSourceIds]),
    ),
  });

  const requestedThreadProfiles = Object.fromEntries(
    REQUESTABLE_THREAD_MODEL_KINDS.map((kind) => [
      kind,
      resolveRequestedThreadProfileAlias({
        execution: input[kind],
        legacyProfileAlias: input[`${kind}ProfileAlias`],
        kind,
      }),
    ]),
  ) as Record<
    RequestableThreadModelKind,
    ReturnType<typeof resolveRequestedThreadProfileAlias>
  >;
  const persistedThreadSettingsWithSnapshots =
    await resolveThreadModelSettingsSnapshots(persistedThreadSettings);
  const normalizedThreadSettings = await pruneUnavailableThreadModelAliases(
    normalizeThreadModelSettings({
      ...persistedThreadSettingsWithSnapshots,
      ...Object.fromEntries(
        REQUESTABLE_THREAD_MODEL_KINDS.flatMap((kind) =>
          requestedThreadProfiles[kind].provided
            ? [
                [
                  `${kind}ProfileAlias`,
                  requestedThreadProfiles[kind].profileAlias,
                ],
              ]
            : [],
        ),
      ),
    }),
  );
  await validateThreadModelSettings(normalizedThreadSettings);
  const normalizedThreadSettingsWithSnapshots =
    await resolveThreadModelSettingsSnapshots(normalizedThreadSettings);

  // The turn's facts are settled; every capability that has async work of its
  // own now gets one shot at them. What comes back replaces its selection and
  // is otherwise opaque — the pipeline files it under the tool's name.
  const preflight = await runTurnPreflights({
    selections: turnToolSelections,
    command: resolvedCommand
      ? {
          kind: resolvedCommand.kind,
          ...(resolvedCommand.toolName
            ? { toolName: resolvedCommand.toolName }
            : {}),
        }
      : null,
    enabledSkills,
    executionByModelKind: {
      image: imageExecution,
      vision: visionExecution,
    },
    requestedProfileAliasByModelKind: Object.fromEntries(
      REQUESTABLE_THREAD_MODEL_KINDS.flatMap((kind) =>
        requestedThreadProfiles[kind].provided
          ? [[kind, requestedThreadProfiles[kind].profileAlias ?? null]]
          : [],
      ),
    ),
    threadProfileAliasByModelKind: Object.fromEntries(
      THREAD_MODEL_KINDS.map((threadKind) => [
        MODEL_KIND_BY_THREAD_KIND[threadKind],
        normalizedThreadSettingsWithSnapshots[`${threadKind}ProfileAlias`],
      ]),
    ),
  });

  const webAccessEnabled = resolveWebSearchEnabled({
    tools: toolsWithCapabilityDefaults,
    enabledSkills,
  });
  const toolOverrides: Record<string, unknown> = {
    ...turnToolSelections,
    ...preflight.selections,
  };
  const effectiveTools = buildEffectiveToolsSelection({
    baseTools: toolsWithCapabilityDefaults,
    skillIds: selectedSkillIds,
    ...(invokedSkillIds.length > 0 ? { invokedSkillIds } : {}),
    webAccessEnabled,
    ...(Object.keys(toolOverrides).length > 0 ? { toolOverrides } : {}),
  });
  // A persona-owned thread narrows the permissions to the persona's allowlist
  // before anything downstream reads them. Resolved once here (built-in slug or
  // workspace row) and handed to the agent assembly on the prepared turn.
  const persona = await resolvePersona({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    personaId: thread.personaId,
  });
  const personaToolPermissions = applyPersonaToolAllowlist(
    resolveToolPermissions({
      command: resolvedCommand,
      selectedSkillRuntime,
      tools: effectiveTools,
    }),
    persona,
  );
  // Last, so nothing above can widen it: with nobody present only the
  // read-class allow-list stays permitted.
  const toolPermissions = input.unattended
    ? applyUnattendedToolPolicy(personaToolPermissions)
    : personaToolPermissions;
  const runtimeTools = buildRuntimeTools({
    toolPermissions,
    tools: effectiveTools,
  });
  const commandSuccessCriteria =
    resolvedCommand?.workflow?.successCriteria ??
    selectedSkillRuntime.successCriteria;
  const profileAlias = resolvedChatModel.profileAlias;
  const modelAlias = resolvedChatModel.modelAlias;
  const chatProfile = await resolveActiveChatProfileByAlias(profileAlias);
  const llm = await resolvePreparedLlmConfig({
    workspaceId: workspace.id,
    userId: input.userId,
    chatProfile,
    llm: input.llm,
  });
  const providerModel =
    llm?.providerModel?.trim() ||
    (llm?.executionMode === "BYOK"
      ? llm?.modelAlias?.trim() || modelAlias
      : modelAlias);
  const userMessageId =
    existingUserMessage?.id ?? input.userMessageIdOverride ?? randomUUID();
  // Resolved here rather than after the user message is persisted because the
  // vision fallback bills against this trace id, and the fallback runs before
  // the message row exists. `userMessage.id` is `userMessageId` in both
  // branches, so the value is unchanged.
  const runTraceId = existingUserMessage
    ? `thread-run:${randomUUID()}`
    : userMessageId;
  const hasSubmittedImages = (input.images?.length ?? 0) > 0;
  const savedInputImages =
    existingUserMessage || !hasSubmittedImages
      ? []
      : await saveChatInputImages({
          workspaceId: workspace.id,
          messageId: userMessageId,
          images: input.images,
        });
  const existingImageParts =
    input.existingImageParts ??
    extractImagePartsFromContentJson(input.existingUserMessage?.contentJson);
  const savedImages =
    savedInputImages.length > 0
      ? savedInputImages
      : await hydrateImageParts(
          cloneImagePartsForMessage({
            workspaceId: workspace.id,
            messageId: userMessageId,
            parts: existingImageParts,
          }),
        );
  let imageParts = savedImages.map((image) => image.part);
  let preflightBilling: PreflightBillingTrace[] = [];
  let pendingVisionFallbackBilling: VisionFallbackBillingItem[] = [];
  const preflightThinkingSteps: ThinkingStepTrace[] = [];
  const agentText = buildInvocationAugmentedText({
    invocation: resolvedInvocation,
    text: buildCommandAugmentedText({
      command: resolvedCommand,
      text: messageContent,
    }),
  });
  let agentMessageContent: string | AgentMultimodalContentPart[] = agentText;
  if (savedImages.length > 0) {
    // Only explicit synced model capability enables direct multimodal input.
    if (chatProfileSupportsImageInput({ chatProfile })) {
      const step = createVisionCapabilityStep({
        chatModelAlias: modelAlias,
        imageCount: savedImages.length,
        sequence: PREFLIGHT_VISION_CAPABILITY_SEQUENCE,
        supported: true,
      });
      preflightThinkingSteps.push(step);
      input.onPreflightThinkingStep?.(step);
      agentMessageContent = await buildDirectMultimodalContent({
        text: agentText,
        images: savedImages,
      });
    } else {
      const step = createVisionCapabilityStep({
        chatModelAlias: modelAlias,
        imageCount: savedImages.length,
        sequence: PREFLIGHT_VISION_CAPABILITY_SEQUENCE,
        supported: false,
      });
      preflightThinkingSteps.push(step);
      input.onPreflightThinkingStep?.(step);
      const existingFallback = buildExistingVisionFallback({
        chatModelAlias: modelAlias,
        text: agentText,
        images: savedImages,
      });
      let visionFallback = existingFallback;
      if (!visionFallback) {
        // Describing images costs money, so this path needs a billing port.
        // Reusing an already-stored description does not.
        const visionBilling = dependencies.billing;
        if (!visionBilling) {
          throw new ContentError(
            500,
            "BILLING_UNAVAILABLE",
            "Billing is required to describe images with a vision model",
          );
        }
        visionFallback = await buildVisionFallback({
          chatModelAlias: modelAlias,
          workspace,
          billing: visionBilling,
          threadId: thread.id,
          userId: input.userId,
          userMessageId,
          traceId: runTraceId,
          meterUsage: dependencies.meterUsage,
          text: agentText,
          images: savedImages,
          onThinkingStep: input.onPreflightThinkingStep,
          requestedVisionProfileAlias: requestedThreadProfiles.vision.provided
            ? requestedThreadProfiles.vision.profileAlias
            : undefined,
          threadVisionProfileAlias: normalizedThreadSettings.visionProfileAlias,
          visionExecution,
        });
      }
      agentMessageContent = visionFallback.agentMessageContent;
      imageParts = visionFallback.imageParts;
      preflightBilling = visionFallback.preflightBilling ?? [];
      pendingVisionFallbackBilling = visionFallback.billingItems ?? [];
      preflightThinkingSteps.push(...visionFallback.steps);
    }
  }
  // Appended last: the vision model must not see page text, and a command or
  // invocation may have replaced the prompt entirely.
  const webPageParts = resolveTurnWebPageParts({
    existingUserMessage,
    webPages: input.webPages,
    existingWebPageParts: input.existingWebPageParts,
  });
  agentMessageContent = appendWebPagesToAgentContent(
    agentMessageContent,
    webPageParts,
  );
  const baseMessageContentJson = buildMessageContentJson({
    text: displayMessageContent,
    images: imageParts,
    webPages: webPageParts,
  });
  const messageContentJson = baseMessageContentJson;

  const userMessage =
    existingUserMessage ??
    (await createMessageRecord({
      id: userMessageId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: thread.id,
      parentMessageId: input.userMessageParentId ?? null,
      role: "user",
      content: displayMessageContent,
      contentJson: messageContentJson,
      createdBy: input.userId,
      // Scheduled and dispatched turns are not a person using the product.
      recordActivity: !input.unattended,
      metadata: {
        source: "api",
        ...(mentionedSourceIds.length > 0
          ? {
              mentionedSourceIds,
              effectiveMentionedSourceIds,
            }
          : {}),
        sourceIds: selectedSourceIds,
        effectiveSourceIds: selectedScopeSourceIds,
        ...(input.onScreen ? { onScreen: input.onScreen } : {}),
        skillIds: selectedSkillIds,
        ...(invokedSkillIds.length > 0 ? { invokedSkillIds } : {}),
        ...(resolvedCommand
          ? {
              command: buildThreadCommandMetadata(resolvedCommand),
            }
          : {}),
        options: buildTurnOptionsSnapshot({ tools: effectiveTools }),
        // Whatever the capabilities asked to have on the record. The pipeline
        // carries the fields without reading them.
        ...preflight.messageMetadata,
        versionOf: input.userMessageParentId ?? null,
      },
    }));
  const createdUserMessage = !existingUserMessage;

  const isFirstAssistantResponse = !messageRecords.some(
    (message) =>
      message.role === "assistant" && !isContextExcludedMessage(message),
  );
  const isFirstAssistantAttempt = !messageRecords.some(
    (message) => message.role === "assistant",
  );
  const initialTitle = thread.title;
  const persistedResolvedThreadSettings = applyResolvedThreadModelSettings(
    normalizedThreadSettingsWithSnapshots,
    requestedExecutionMode !== "BYOK" &&
      (requestedProfileAlias || requestedModelAlias)
      ? {
          llm: {
            profileAlias,
            modelAlias,
          },
        }
      : {},
  );

  const threadModelSettingsChanged = (
    Object.keys(
      persistedResolvedThreadSettings,
    ) as (keyof ThreadModelSettings)[]
  ).some(
    (key) =>
      persistedResolvedThreadSettings[key] !== originalThreadSettings[key],
  );

  if (threadModelSettingsChanged) {
    const updatedThread = await updateThreadModelSettingsRecord({
      threadId: thread.id,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      modelSettings: persistedResolvedThreadSettings,
    });
    if (updatedThread) {
      thread = updatedThread;
    }
  }
  const agentMode = input.agentMode ?? "continue";
  const latestAssistantCheckpoint =
    agentMode === "continue"
      ? resolveLatestAssistantFinalCheckpoint(contextMessageRecords)
      : null;
  const agentBaseCheckpoint =
    input.agentBaseCheckpoint !== undefined
      ? input.agentBaseCheckpoint
      : latestAssistantCheckpoint;

  const llmIdempotencyKey =
    input.idempotencyKey ||
    (assistantMessageParentId
      ? `thread-refresh:${userMessage.id}:${assistantMessageParentId}:${randomUUID()}`
      : `thread-stream:${userMessage.id}:assistant`);

  const agentRunThreadId = input.agentRunThreadId ?? thread.id;
  const toolApprovalResume = input.toolApprovalResume ?? null;
  const continuedAssistantMessage = input.assistantMessageId
    ? (messageRecords.find(
        (message) =>
          message.id === input.assistantMessageId &&
          message.role === "assistant",
      ) ?? null)
    : null;
  const traceContinuation = resolveTraceContinuationMetadata(
    continuedAssistantMessage,
  );
  if (input.assistantMessageId && !continuedAssistantMessage) {
    throw new ContentError(
      404,
      "ASSISTANT_MESSAGE_NOT_FOUND",
      "Assistant message not found for continuation",
    );
  }
  const reasoningRun = beginReasoningRun({
    runId: input.idempotencyKey ?? randomUUID(),
    continuation: Boolean(input.assistantMessageId),
    metadata: continuedAssistantMessage?.metadata,
  });
  let userMessageWithTraceId = existingUserMessage
    ? userMessage
    : ((await updateMessageMetadataRecord({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: thread.id,
        messageId: userMessage.id,
        metadata: {
          ...userMessage.metadata,
          traceId: runTraceId,
        },
      })) ?? {
        ...userMessage,
        metadata: { ...userMessage.metadata, traceId: runTraceId },
      });

  const refreshAgentStepBudget = input.refreshAgentStepBudget
    ? collectRefreshAgentRunOrigins({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: thread.id,
        userMessage: userMessageWithTraceId,
        messages: messageRecords,
      })
    : undefined;
  // Record the actual graph before any model/tool can run, including failures
  // and zero-output cancellations which never create an assistant checkpoint.
  // The projection reads and appends under the repository's existing row lock.
  let recordedUser: typeof userMessageWithTraceId | null = null;
  await persistMessageProjection({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
    messageId: userMessage.id,
    project: (current) => {
      const metadata = appendAgentRunOrigin({
        current,
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: thread.id,
        userMessageId: userMessage.id,
        graphThreadId: agentBaseCheckpoint?.threadId ?? agentRunThreadId,
        priorGraphThreadIds:
          refreshAgentStepBudget?.graphThreadIds ??
          (existingUserMessage && !readAgentRunOrigins(current.metadata).length
            ? [thread.id]
            : []),
      });
      recordedUser = { ...current, metadata };
      return { metadata };
    },
  });
  if (!recordedUser)
    throw new ContentError(
      409,
      "AGENT_STEP_REFRESH_UNAVAILABLE",
      "The user message disappeared before execution could be recorded.",
    );
  userMessageWithTraceId = recordedUser;

  if (pendingVisionFallbackBilling.length > 0) {
    preflightBilling = buildVisionFallbackPreflightBilling({
      items: pendingVisionFallbackBilling,
    });
  }

  return {
    localCaller: input.localCaller,
    userId: input.userId,
    workspace,
    thread,
    messageContent,
    messageContentJson,
    imageParts,
    preflightBilling,
    preflightThinkingSteps,
    agentMessageContent,
    mentionedSourceIds,
    effectiveMentionedSourceIds,
    selectedSourceIds,
    sourceIds,
    sourceSelectionRevision: persistedSourceSelection.revision,
    sourceScope,
    webAccessEnabled,
    command: resolvedCommand,
    invocation: resolvedInvocation,
    commandSuccessCriteria: commandSuccessCriteria ?? { kind: "none" },
    ...(selectedSkillRuntime.toolPolicy
      ? { activeToolPolicy: selectedSkillRuntime.toolPolicy }
      : {}),
    toolPermissions,
    persona,
    effectiveTools,
    runtimeTools,
    turnState: preflight.turnState,
    timezone,
    onScreen: input.onScreen
      ? { viewing, sidePanel: input.onScreen.sidePanel ?? null }
      : null,
    onScreenRequest: onScreenThatTookEffect(input.onScreen, viewing !== null),
    recordedPageRead: input.recordedPageRead ?? null,
    userMessage: userMessageWithTraceId,
    runTraceId,
    createdUserMessage,
    reasoningRun,
    assistantMessageParentId,
    assistantMessageId: input.assistantMessageId ?? null,
    assistantMessageIdOverride: input.assistantMessageIdOverride ?? null,
    profileAlias,
    modelAlias,
    providerModel,
    chatProfile,
    llm,
    llmIdempotencyKey,
    agentMode,
    agentBaseCheckpoint,
    refreshAgentStepBudget,
    agentRunThreadId,
    toolApprovalResume,
    traceContinuation,
    isFirstAssistantResponse,
    isFirstAssistantAttempt,
    initialTitle,
    failurePersistence: input.failurePersistence ?? "persist-error-turn",
    ...(input.unattended ? { unattended: true as const } : {}),
    ...(input.creditCap !== undefined ? { creditCap: input.creditCap } : {}),
    ...(input.hostContext !== undefined
      ? { hostContext: input.hostContext }
      : {}),
    // The web client sends the MCP selection inside tools.mcp (sources-hub
    // picker); the top-level field remains for API callers. Without this
    // fallback the picker selection never reached the turn at all.
    mcpInstallIds:
      input.mcpInstallIds ?? mcpInstallIdsFromTools(input.tools) ?? [],
    enabledSkills,
    invokedSkillIds,
  };
}

/**
 * Narrow the untyped tools map's `mcp` entry to its install selection. The
 * route schema validates the shape, but ThreadToolsSelection is deliberately
 * opaque here, so re-narrow defensively.
 */
function mcpInstallIdsFromTools(
  tools: ThreadToolsSelection | undefined,
): string[] | undefined {
  const mcp = tools?.mcp;
  if (!mcp || typeof mcp !== "object") {
    return undefined;
  }
  const installIds = (mcp as { installIds?: unknown }).installIds;
  if (!Array.isArray(installIds)) {
    return undefined;
  }
  const ids = installIds
    .filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    )
    .slice(0, 10);
  return ids.length > 0 ? ids : undefined;
}

function resolveLatestAssistantFinalCheckpoint(
  messageRecords: Awaited<ReturnType<typeof listMessageRecordsByThread>>,
) {
  // Failed summaries remain excluded from model text, but their verified
  // checkpoint is the continuation base for the saved execution progress.
  const messages = collapseSupersededMessages(messageRecords);

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") {
      continue;
    }

    const stepStop =
      message.metadata?.isCancelled === true
        ? null
        : readAgentRunStop(message.metadata?.agentRunStop);
    if (isContextExcludedMessage(message) && !stepStop) continue;
    const checkpoint = resolveAgentCheckpointMetadata(message);
    if (checkpoint?.final) {
      return checkpoint.final;
    }
    if (stepStop) {
      throw new ContentError(
        409,
        "AGENT_STEP_CONTINUATION_UNAVAILABLE",
        "Saved progress checkpoint is unavailable. The run cannot be continued safely.",
      );
    }
  }

  return null;
}

/**
 * What of the request's on-screen facts this generation actually used: a
 * preview that did not resolve against the person's access is left out. Ids
 * only, as sent; stored on the assistant message for a resume (Issue #793).
 */
function onScreenThatTookEffect(
  onScreen: StreamThreadEventInput["onScreen"],
  viewingResolved: boolean,
): OnScreen | null {
  if (!onScreen) return null;
  const viewing = viewingResolved ? onScreen.viewing : undefined;
  const { sidePanel } = onScreen;
  return viewing || sidePanel
    ? { ...(viewing ? { viewing } : {}), ...(sidePanel ? { sidePanel } : {}) }
    : null;
}
