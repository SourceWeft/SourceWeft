import type {
  ChatCompleteResult,
  RouteDecision,
  UsageInfo,
} from "@sourceweft/model-gateway";
import type { LlmExecutionConfig } from "../../content/model-gateway-audit";
import type { ContentBillingPort } from "../../content/billing-port";
import { resolveModelGatewayProfile } from "../../../shared/model-gateway/client";
import { openBilledModelGateway } from "../../../shared/model-gateway";
import type {
  BilledModelGateway,
  BilledRequestOptions,
  MeteredModelCallTrace,
} from "../../../shared/model-gateway";
import type { MeterUsageFn } from "../../../shared/model-gateway/billing/settle";
import { ContentError } from "../../content/errors";
import { requireContentWorkspace } from "../../workspace/guards";
import { workspaceService } from "../../workspace";
import type {
  ChatMessageImagePart,
  PreflightBillingTrace,
  PreparedThreadTurn,
  ThinkingStepTrace,
} from "./types";

export const CHAT_VISION_FALLBACK_OPERATION = "chat.vision_fallback";
const VISION_FALLBACK_IDEMPOTENCY_PREFIX = "vision-fallback";
export const PREFLIGHT_VISION_FALLBACK_SEQUENCE = -1;

export type VisionFallbackBillingItem = {
  imageId: string;
  imageFileName: string;
  gatewayConfigId: string;
  profileAlias: string;
  modelAlias: string;
  usage?: UsageInfo;
  provider?: string | null;
  providerModel?: string | null;
  routeDecision?: RouteDecision;
  /**
   * Ledger metadata known before the describe call is issued. The provider /
   * route fields above are only known afterwards, so they are folded in when
   * the preflight trace is assembled rather than sent to the meter.
   */
  billingMetadata: Record<string, unknown>;
  /**
   * The billed gateway settles each describe call as it completes. The trace is
   * carried here and mapped into a `PreflightBillingTrace` later in the turn,
   * which keeps the two-phase shape the turn outcome depends on.
   */
  meteredCall: MeteredModelCallTrace | null;
};

export type VisionFallbackResult = {
  agentMessageContent: string;
  imageParts: ChatMessageImagePart[];
  billingItems: VisionFallbackBillingItem[];
  preflightBilling: PreflightBillingTrace[];
  steps: ThinkingStepTrace[];
};

export function buildVisionFallbackText(input: {
  text: string;
  descriptions: Array<{ fileName: string; description: string }>;
}) {
  return [
    input.text.trim(),
    "",
    `The user attached ${input.descriptions.length} image(s). Vision descriptions generated for this turn:`,
    ...input.descriptions.map(
      (description, index) =>
        `[image ${index + 1}: ${description.fileName}]\n${description.description}`,
    ),
  ]
    .filter((line, index) => index !== 0 || line.length > 0)
    .join("\n")
    .trim();
}

export function buildVisionFallbackDescriptionPrompt(text: string) {
  return (
    "Describe the attached image only with details relevant to answering the user's question. Do not run a separate OCR pass. Mention visible text only when it is relevant to the question.\n\n" +
    `User question:\n${text.trim() || "No text question was provided."}`
  );
}

/**
 * Pinned billing identity for one described image.
 *
 * Both strings are load-bearing: they address rows that may already exist in
 * the ledger. Changing either one re-meters an already-charged reference and
 * bills every affected user a second time, so they are built here, in one
 * place, and must never be reworded.
 */
export function buildVisionFallbackIdempotencyKey(input: {
  userMessageId: string;
  imageId: string;
}) {
  return `${VISION_FALLBACK_IDEMPOTENCY_PREFIX}:${input.userMessageId}:${input.imageId}`;
}

export function buildVisionFallbackReferenceId(input: {
  threadId: string;
  userMessageId: string;
  imageId: string;
}) {
  return `thread:${input.threadId}:message:${input.userMessageId}:image:${input.imageId}:vision-fallback`;
}

function createVisionFallbackStartStep(input: {
  chatModelAlias: string;
  imageCount: number;
  sequence: number;
  visionModelAlias: string;
  visionProfileAlias: string;
}): ThinkingStepTrace {
  return {
    id: "vision-fallback-describe",
    kind: "state",
    title: "Preparing image descriptions with vision model",
    status: "in_progress",
    items: [`${input.imageCount} image(s)`],
    sequence: input.sequence,
    description: `${input.chatModelAlias} will receive text descriptions from ${input.visionModelAlias}.`,
    metadata: {
      chatModelAlias: input.chatModelAlias,
      imageCount: input.imageCount,
      strategy: "vision_fallback",
      visionModelAlias: input.visionModelAlias,
      visionProfileAlias: input.visionProfileAlias,
    },
  };
}

function createVisionFallbackCompleteStep(input: {
  chatModelAlias: string;
  images: Array<{
    description: string;
    fileName: string;
    imageId: string;
    mimeType: string;
    url: string;
  }>;
  sequence: number;
  visionModelAlias: string;
  visionProfileAlias: string;
}): ThinkingStepTrace {
  return {
    id: "vision-fallback-describe",
    kind: "state",
    title: "Prepared image descriptions with vision model",
    status: "completed",
    items: input.images.map((image) => image.fileName),
    sequence: input.sequence,
    description: `${input.visionModelAlias} described the image(s); ${input.chatModelAlias} will answer from those descriptions.`,
    metadata: {
      chatModelAlias: input.chatModelAlias,
      imageCount: input.images.length,
      images: input.images,
      strategy: "vision_fallback",
      visionModelAlias: input.visionModelAlias,
      visionProfileAlias: input.visionProfileAlias,
    },
  };
}

export function buildExistingVisionFallback(input: {
  chatModelAlias: string;
  text: string;
  images: Array<{ part: ChatMessageImagePart; dataUrl: string }>;
}): VisionFallbackResult | null {
  const descriptions = input.images
    .map((image) =>
      image.part.visionDescription
        ? {
            fileName: image.part.fileName,
            description: image.part.visionDescription,
          }
        : null,
    )
    .filter((item): item is { fileName: string; description: string } =>
      Boolean(item),
    );

  if (descriptions.length !== input.images.length) {
    return null;
  }

  return {
    agentMessageContent: buildVisionFallbackText({
      text: input.text,
      descriptions,
    }),
    imageParts: input.images.map((image) => image.part),
    billingItems: [] as VisionFallbackBillingItem[],
    preflightBilling: [] as PreflightBillingTrace[],
    steps: [
      createVisionFallbackCompleteStep({
        chatModelAlias: input.chatModelAlias,
        images: input.images.map((image) => ({
          description: image.part.visionDescription ?? "",
          fileName: image.part.fileName,
          imageId: image.part.id,
          mimeType: image.part.mimeType,
          url: image.part.url,
        })),
        sequence: PREFLIGHT_VISION_FALLBACK_SEQUENCE,
        visionModelAlias: input.images[0]?.part.visionModelAlias ?? "vision",
        visionProfileAlias:
          input.images[0]?.part.visionProfileAlias ?? "vision",
      }),
    ],
  };
}

async function runVisionFallbackDescription(input: {
  gateway: BilledModelGateway;
  modelAlias: string;
  execution?: LlmExecutionConfig;
  prompt: string;
  dataUrl: string;
  options: BilledRequestOptions;
}): Promise<ChatCompleteResult> {
  return input.gateway.chat.complete(
    {
      model: input.modelAlias,
      ...(input.execution ? input.execution : {}),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: input.prompt,
            },
            {
              type: "image_url",
              image_url: {
                url: input.dataUrl,
              },
            },
          ],
        },
      ],
    },
    input.options,
  );
}

export async function buildVisionFallback(input: {
  chatModelAlias: string;
  workspace: Awaited<ReturnType<typeof requireContentWorkspace>>;
  billing: ContentBillingPort;
  threadId: string;
  userId: string;
  userMessageId: string;
  traceId: string;
  text: string;
  images: Array<{ part: ChatMessageImagePart; dataUrl: string }>;
  onThinkingStep?: (step: ThinkingStepTrace) => void;
  requestedVisionProfileAlias?: string | null;
  threadVisionProfileAlias?: string | null;
  visionExecution?: LlmExecutionConfig;
  /** Injected for tests so metering can be driven without a database. */
  meterUsage?: MeterUsageFn;
}): Promise<VisionFallbackResult> {
  let visionProfile;
  const shouldUseDefaultVisionProfile =
    input.requestedVisionProfileAlias === null ||
    (!input.requestedVisionProfileAlias && !input.threadVisionProfileAlias);
  try {
    visionProfile = await resolveModelGatewayProfile({
      kind: "vision",
      requestedProfileAlias:
        input.requestedVisionProfileAlias === null
          ? undefined
          : input.requestedVisionProfileAlias || input.threadVisionProfileAlias,
      defaultRequired: shouldUseDefaultVisionProfile,
    });
    if (
      !visionProfile &&
      (input.requestedVisionProfileAlias || input.threadVisionProfileAlias)
    ) {
      visionProfile = await resolveModelGatewayProfile({
        kind: "vision",
        defaultRequired: true,
      });
    }
  } catch (error) {
    throw new ContentError(
      400,
      "VISION_MODEL_REQUIRED",
      error instanceof Error
        ? error.message
        : "Choose an image-capable chat model or configure a vision model",
    );
  }
  if (!visionProfile) {
    throw new ContentError(
      400,
      "VISION_MODEL_REQUIRED",
      "Choose an image-capable chat model or configure a vision model",
    );
  }

  // The describe pass genuinely charges the customer, so it opens a billed
  // scope rather than a raw client. Settlement happens per call inside the
  // wrapper; the resulting traces are carried forward and turned into
  // PreflightBillingTrace values once the turn's trace id is known.
  // 谁问谁付: a guest's describe pass bills the guest's own personal org, not
  // the host team. Members bill the workspace's org, unchanged.
  const billingTeamId = await workspaceService.resolveBillingOrganizationId({
    workspaceId: input.workspace.id,
    userId: input.userId,
    workspaceOrganizationId: input.workspace.organizationId,
  });

  const { gateway, scope } = await openBilledModelGateway({
    billing: input.billing,
    gatewayConfigId: visionProfile.gatewayConfigId,
    meterUsage: input.meterUsage,
    context: {
      teamId: billingTeamId,
      workspaceId: input.workspace.id,
      actorUserId: input.userId,
      feature: "chat",
      intent: { mode: "billed" },
      scopeKind: "thread-turn",
      scopeId: input.traceId,
      threadId: input.threadId,
      messageId: input.userMessageId,
    },
  });
  const descriptions: Array<{
    imageId: string;
    fileName: string;
    description: string;
  }> = [];
  const billingItems: VisionFallbackBillingItem[] = [];
  const startStep = createVisionFallbackStartStep({
    chatModelAlias: input.chatModelAlias,
    imageCount: input.images.length,
    sequence: PREFLIGHT_VISION_FALLBACK_SEQUENCE,
    visionModelAlias: visionProfile.modelAlias,
    visionProfileAlias: visionProfile.profileAlias,
  });
  const steps: ThinkingStepTrace[] = [startStep];
  input.onThinkingStep?.(startStep);

  for (const image of input.images) {
    const billingMetadata = {
      traceId: input.traceId,
      threadId: input.threadId,
      messageId: input.userMessageId,
      imageId: image.part.id,
      imageFileName: image.part.fileName,
      chatModelAlias: input.chatModelAlias,
    };
    // settle() appends at most one trace per call, so the tail beyond this
    // mark is this image's trace.
    const meteredBefore = scope.meteredCalls().length;
    const result = await runVisionFallbackDescription({
      gateway,
      modelAlias: visionProfile.modelAlias,
      execution: input.visionExecution,
      prompt: buildVisionFallbackDescriptionPrompt(input.text),
      dataUrl: image.dataUrl,
      options: {
        traceId: input.userMessageId,
        operation: CHAT_VISION_FALLBACK_OPERATION,
        modelKind: "vision",
        profileAlias: visionProfile.profileAlias,
        modelAlias: visionProfile.modelAlias,
        gatewayConfigId: visionProfile.gatewayConfigId,
        idempotencyKey: buildVisionFallbackIdempotencyKey({
          userMessageId: input.userMessageId,
          imageId: image.part.id,
        }),
        referenceId: buildVisionFallbackReferenceId({
          threadId: input.threadId,
          userMessageId: input.userMessageId,
          imageId: image.part.id,
        }),
        billingMetadata,
      },
    });
    const description =
      typeof result.raw.content === "string"
        ? result.raw.content
        : String(result.raw.content ?? "");
    descriptions.push({
      imageId: image.part.id,
      fileName: image.part.fileName,
      description: description.trim(),
    });
    billingItems.push({
      imageId: image.part.id,
      imageFileName: image.part.fileName,
      gatewayConfigId: visionProfile.gatewayConfigId,
      profileAlias: visionProfile.profileAlias,
      modelAlias: visionProfile.modelAlias,
      usage: result.usage,
      provider: result.provider ?? null,
      providerModel: result.providerModel ?? null,
      ...(result.routeDecision ? { routeDecision: result.routeDecision } : {}),
      billingMetadata,
      meteredCall: scope.meteredCalls()[meteredBefore] ?? null,
    });
  }

  const completedStep = createVisionFallbackCompleteStep({
    chatModelAlias: input.chatModelAlias,
    images: input.images.map((image) => {
      const description = descriptions.find(
        (item) => item.imageId === image.part.id,
      );
      return {
        description: description?.description ?? "",
        fileName: image.part.fileName,
        imageId: image.part.id,
        mimeType: image.part.mimeType,
        url: image.part.url,
      };
    }),
    sequence: PREFLIGHT_VISION_FALLBACK_SEQUENCE,
    visionModelAlias: visionProfile.modelAlias,
    visionProfileAlias: visionProfile.profileAlias,
  });
  steps[0] = completedStep;
  input.onThinkingStep?.(completedStep);

  const fallbackText = buildVisionFallbackText({
    text: input.text,
    descriptions,
  });

  return {
    agentMessageContent: fallbackText,
    imageParts: input.images.map((image) => {
      const description = descriptions.find(
        (item) => item.imageId === image.part.id,
      );
      return {
        ...image.part,
        ...(description?.description
          ? { visionDescription: description.description }
          : {}),
        visionModelAlias: visionProfile.modelAlias,
        visionProfileAlias: visionProfile.profileAlias,
      };
    }),
    billingItems,
    preflightBilling: [] as PreflightBillingTrace[],
    steps,
  };
}

/**
 * Second phase of the vision fallback's billing: turns the traces the billed
 * gateway settled during the describe pass into the turn's
 * `PreflightBillingTrace` list.
 *
 * The two phases stay separate because the provider and route the gateway
 * actually chose are only known once each describe call has returned, and the
 * turn outcome and preflight thinking steps read this shape.
 */
export function buildVisionFallbackPreflightBilling(input: {
  items: VisionFallbackBillingItem[];
}): PreflightBillingTrace[] {
  const traces: PreflightBillingTrace[] = [];
  for (const item of input.items) {
    const metered = item.meteredCall;
    if (!metered) {
      continue;
    }

    traces.push({
      id: item.imageId,
      operation: CHAT_VISION_FALLBACK_OPERATION,
      modelKind: "vision",
      modelAlias: item.modelAlias,
      profileAlias: item.profileAlias,
      consumedCredits: metered.consumedCredits,
      billedBy: metered.billedBy ?? "skipped",
      skipReason: metered.skipReason ?? null,
      usage: item.usage,
      metadata: {
        ...item.billingMetadata,
        provider: item.provider ?? null,
        providerModel: item.providerModel ?? null,
        routeDecision: item.routeDecision ?? null,
        idempotencyReplayed: metered.billing?.idempotencyReplayed ?? false,
        providerCostUsd: metered.providerCostUsd,
        pricingSnapshot: metered.pricingSnapshot,
      },
    });
  }

  return traces;
}

/**
 * Combines two turns' worth of vision-fallback billing traces, base first.
 * `PreparedThreadTurn["preflightBilling"]` is itself a list, so merging is
 * concatenation; an absent side (a second send path that ran no vision
 * fallback) returns the other side unchanged.
 */
export function mergePreflightBilling(
  base: PreparedThreadTurn["preflightBilling"],
  extra: PreparedThreadTurn["preflightBilling"],
): PreparedThreadTurn["preflightBilling"] {
  if (!base) {
    return extra;
  }
  if (!extra) {
    return base;
  }
  return [...base, ...extra];
}
