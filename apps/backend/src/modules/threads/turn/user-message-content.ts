import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type {
  ChatInputWebPage,
  ChatMessageWebPagePart,
} from "@sourceweft/contracts";
import { ContentError } from "../../content/errors";
import type { ContentBillingPort } from "../../content/billing-port";
import type { MessageRecord } from "../../content/types";
import type { LlmExecutionConfig } from "../../content/model-gateway-audit";
import type { MeterUsageFn } from "../../../shared/model-gateway/billing/settle";
import { createMessageRecord } from "../message-repository";
import {
  buildChatImageStorageKey,
  downloadChatImageObject,
  getContentStorageBucketName,
  uploadChatImageObject,
} from "../../sources/storage";
import { extractImagePartsFromContentJson } from "./message-image-parts";
import {
  appendWebPagesToAgentContent,
  createWebPageParts,
  extractWebPagePartsFromContentJson,
} from "./message-web-page-parts";
import {
  buildExistingVisionFallback,
  buildVisionFallback,
  buildVisionFallbackPreflightBilling,
  type VisionFallbackBillingItem,
} from "./vision-fallback";
import type {
  AgentMultimodalContentPart,
  ChatInputImage,
  ChatMessageImagePart,
  MessageContentJson,
  PreflightBillingTrace,
  PreparedThreadTurn,
  StreamThreadEventInput,
  ThinkingStepTrace,
} from "./types";

const CHAT_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_CHAT_IMAGE_COUNT = 8;
const MAX_CHAT_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;
export const PREFLIGHT_VISION_CAPABILITY_SEQUENCE = -2;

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

export async function saveChatInputImages(input: {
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
export function resolveTurnWebPageParts(input: {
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

export function buildMessageContentJson(input: {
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

function chatProfileSupportsImageInput(input: {
  chatProfile: PreparedThreadTurn["chatProfile"];
}) {
  const configJson =
    input.chatProfile.configJson &&
    typeof input.chatProfile.configJson === "object"
      ? (input.chatProfile.configJson as Record<string, unknown>)
      : {};
  return configJson.supportsImageInput === true;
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

/** Inputs for {@link buildUserMessageContent}: one user turn's text, images, web pages and vision routing. */
export type UserMessageContentInput = {
  workspace: PreparedThreadTurn["workspace"];
  threadId: string;
  userId: string;
  userMessageId: string;
  runTraceId: string;
  /** The text stored on the message row. */
  displayText: string;
  /** The text handed to the model (commands and skill invocations expanded). */
  agentText: string;
  images?: StreamThreadEventInput["images"];
  existingImageParts?: StreamThreadEventInput["existingImageParts"];
  existingUserMessage?: StreamThreadEventInput["existingUserMessage"];
  webPages?: StreamThreadEventInput["webPages"];
  existingWebPageParts?: StreamThreadEventInput["existingWebPageParts"];
  chatProfile: PreparedThreadTurn["chatProfile"];
  modelAlias: string;
  vision: {
    requestedProfileAlias?: string | null;
    threadProfileAlias?: string | null;
    execution: LlmExecutionConfig | undefined;
  };
  onPreflightThinkingStep?: (step: ThinkingStepTrace) => void;
};

export type UserMessageContent = {
  agentMessageContent: PreparedThreadTurn["agentMessageContent"];
  imageParts: PreparedThreadTurn["imageParts"];
  webPageParts: ChatMessageWebPagePart[];
  messageContentJson: PreparedThreadTurn["messageContentJson"];
  preflightBilling: PreparedThreadTurn["preflightBilling"];
  preflightThinkingSteps: PreparedThreadTurn["preflightThinkingSteps"];
};

/**
 * Builds the model-facing content and the stored `contentJson` for one user
 * turn: it saves submitted images (or reuses already-stored ones), either hands
 * the chat model the images directly or has a vision model describe them, then
 * appends any attached web-page content. Shared so a message injected into an
 * already-running run is built by exactly this code (Issue #919).
 *
 * Throws `ContentError`: `VISION_MODEL_REQUIRED` (400) when the chat model
 * cannot take images and no vision model can be resolved, and
 * `BILLING_UNAVAILABLE` (500) when describing images with a vision model needs
 * a billing port that was not supplied.
 */
export async function buildUserMessageContent(
  input: UserMessageContentInput,
  dependencies: { billing?: ContentBillingPort; meterUsage?: MeterUsageFn },
): Promise<UserMessageContent> {
  const hasSubmittedImages = (input.images?.length ?? 0) > 0;
  const savedInputImages =
    input.existingUserMessage || !hasSubmittedImages
      ? []
      : await saveChatInputImages({
          workspaceId: input.workspace.id,
          messageId: input.userMessageId,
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
            workspaceId: input.workspace.id,
            messageId: input.userMessageId,
            parts: existingImageParts,
          }),
        );
  let imageParts = savedImages.map((image) => image.part);
  let preflightBilling: PreflightBillingTrace[] = [];
  let pendingVisionFallbackBilling: VisionFallbackBillingItem[] = [];
  const preflightThinkingSteps: ThinkingStepTrace[] = [];
  let agentMessageContent: string | AgentMultimodalContentPart[] =
    input.agentText;
  if (savedImages.length > 0) {
    // Only explicit synced model capability enables direct multimodal input.
    if (chatProfileSupportsImageInput({ chatProfile: input.chatProfile })) {
      const step = createVisionCapabilityStep({
        chatModelAlias: input.modelAlias,
        imageCount: savedImages.length,
        sequence: PREFLIGHT_VISION_CAPABILITY_SEQUENCE,
        supported: true,
      });
      preflightThinkingSteps.push(step);
      input.onPreflightThinkingStep?.(step);
      agentMessageContent = await buildDirectMultimodalContent({
        text: input.agentText,
        images: savedImages,
      });
    } else {
      const step = createVisionCapabilityStep({
        chatModelAlias: input.modelAlias,
        imageCount: savedImages.length,
        sequence: PREFLIGHT_VISION_CAPABILITY_SEQUENCE,
        supported: false,
      });
      preflightThinkingSteps.push(step);
      input.onPreflightThinkingStep?.(step);
      const existingFallback = buildExistingVisionFallback({
        chatModelAlias: input.modelAlias,
        text: input.agentText,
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
          chatModelAlias: input.modelAlias,
          workspace: input.workspace,
          billing: visionBilling,
          threadId: input.threadId,
          userId: input.userId,
          userMessageId: input.userMessageId,
          traceId: input.runTraceId,
          meterUsage: dependencies.meterUsage,
          text: input.agentText,
          images: savedImages,
          onThinkingStep: input.onPreflightThinkingStep,
          requestedVisionProfileAlias: input.vision.requestedProfileAlias,
          threadVisionProfileAlias: input.vision.threadProfileAlias,
          visionExecution: input.vision.execution,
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
    existingUserMessage: input.existingUserMessage,
    webPages: input.webPages,
    existingWebPageParts: input.existingWebPageParts,
  });
  agentMessageContent = appendWebPagesToAgentContent(
    agentMessageContent,
    webPageParts,
  );
  const messageContentJson = buildMessageContentJson({
    text: input.displayText,
    images: imageParts,
    webPages: webPageParts,
  });

  // Second billing phase: turn the describe pass's settled traces into the
  // turn's preflight billing. Pure and order-independent, so it is folded in
  // here rather than run after the message row is written.
  if (pendingVisionFallbackBilling.length > 0) {
    preflightBilling = buildVisionFallbackPreflightBilling({
      items: pendingVisionFallbackBilling,
    });
  }

  return {
    agentMessageContent,
    imageParts,
    webPageParts,
    messageContentJson,
    preflightBilling,
    preflightThinkingSteps,
  };
}

/**
 * Writes the user message row. Shared with `buildUserMessageContent` so both
 * send paths persist through exactly the same call (Issue #919). The caller
 * owns whether a row is written (a resume or retry reuses its existing row) and
 * assembles `metadata`; this only maps the fields onto `createMessageRecord`.
 */
export async function persistUserMessage(input: {
  id: string;
  workspace: PreparedThreadTurn["workspace"];
  threadId: string;
  userId: string;
  parentMessageId: string | null;
  displayText: string;
  contentJson: UserMessageContent["messageContentJson"];
  metadata: Record<string, unknown>;
  recordActivity: boolean;
}): Promise<MessageRecord> {
  return createMessageRecord({
    id: input.id,
    teamId: input.workspace.organizationId,
    workspaceId: input.workspace.id,
    threadId: input.threadId,
    parentMessageId: input.parentMessageId,
    role: "user",
    content: input.displayText,
    contentJson: input.contentJson,
    createdBy: input.userId,
    recordActivity: input.recordActivity,
    metadata: input.metadata,
  });
}
