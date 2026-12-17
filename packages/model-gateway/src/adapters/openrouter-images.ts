import { buildProviderAuthHeaders } from "../auth-headers";
import type { ImageGenerationTransport } from "./types";
import {
  applyImageStylePrompt,
  assertGeneratedImages,
  buildImageGenerateResult,
  normalizeGeneratedImages,
  parseJsonResponse,
  throwIfHttpError,
} from "./image-utils";
import type { ImageQuality } from "../types";

function isGemini31FlashImagePreview(modelId: string | undefined) {
  return modelId?.trim().toLowerCase() === "google/gemini-3.1-flash-image-preview";
}

function isGeminiImageModel(modelId: string | undefined) {
  return modelId?.trim().toLowerCase().startsWith("google/gemini-") === true;
}

function mapQualityToOpenRouterResolution(
  quality: ImageQuality | undefined,
  input: { supportsLowResolution: boolean },
) {
  switch (quality) {
    case "low":
      return input.supportsLowResolution ? "512" : undefined;
    case "standard":
      return "1K";
    case "higher":
      return "2K";
    case "highest":
      return "4K";
    default:
      return undefined;
  }
}

function buildOpenRouterSizingFields(
  input: Parameters<ImageGenerationTransport["execute"]>[0],
) {
  const { payload, target } = input;
  const fields: Record<string, unknown> = {};
  if (payload.aspectRatio && payload.aspectRatio !== "auto") {
    fields.aspect_ratio = payload.aspectRatio;
  }
  // Other models may reject a resolution tier they do not list with a 400.
  if (isGeminiImageModel(target.providerModel)) {
    const resolution = mapQualityToOpenRouterResolution(payload.quality, {
      supportsLowResolution: isGemini31FlashImagePreview(target.providerModel),
    });
    if (resolution) {
      fields.resolution = resolution;
    }
  }
  return fields;
}

/**
 * OpenRouter's Images API. Every image model OpenRouter lists accepts it,
 * while `/chat/completions` refuses the image-only ones with a 404.
 */
export class OpenRouterImageGenerationTransport
  implements ImageGenerationTransport
{
  readonly kind = "openrouter" as const;

  async execute(input: Parameters<ImageGenerationTransport["execute"]>[0]) {
    const response = await input.fetch(
      `${input.target.baseUrl.replace(/\/+$/, "")}/images`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...input.target.defaultHeaders,
          ...buildProviderAuthHeaders(input.target),
        },
        body: JSON.stringify({
          model: input.target.providerModel,
          prompt: applyImageStylePrompt(input.payload),
          ...buildOpenRouterSizingFields(input),
          ...(input.payload.extraBody ?? {}),
        }),
        signal: input.options?.signal,
      },
    );

    const raw = await parseJsonResponse(response);
    throwIfHttpError(response, raw);

    const images = normalizeGeneratedImages(raw);
    assertGeneratedImages(images);

    return buildImageGenerateResult({
      raw,
      target: input.target,
      images,
      traceId: input.options?.traceId,
    });
  }
}
