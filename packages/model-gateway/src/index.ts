export { createModelGateway, ModelGatewayClient } from "./client";

export {
  ModelGatewayError,
  canonicalProviderModel,
  createHttpGatewayError,
  isFailoverableCode,
  isFailoverableError,
  isRetryableError,
  normalizeGatewayError,
  toGatewayErrorData,
} from "./errors";

export { TTS_UNSUPPORTED_VOICE_REASON } from "./bridge/tts";
export { DEFAULT_IMAGE_GENERATION_REQUEST } from "./types";
export {
  isImageGenerationEndpoint,
  isImageGenerationSizing,
  mapAspectRatioToImageDimensions,
  resolveImageGenerationRequestConfig,
} from "./adapters/image-utils";

export {
  DEFAULT_ALLOWED_MODEL_ALIASES,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
  assertModelAliasAllowed,
  resolveModelGatewayConfig,
  resolveRequestCandidates,
  resolveRequestTarget,
} from "./config";

export {
  TargetHealthRegistry,
  defaultTargetHealthRegistry,
  orderByTargetHealth,
  targetHealthKey,
} from "./target-health";

export {
  STRICT_JSON_SCHEMA_SUPPORT,
  STRICT_JSON_SCHEMA_UNSUPPORTED_TTL_MS,
  StrictJsonSchemaSupportCache,
  defaultStrictJsonSchemaSupport,
} from "./strict-json-schema-support";
export {
  classifyStrictJsonSchemaRejection,
  isStrictJsonSchemaCompatible,
} from "./bridge/strict-json-schema";

export { hasConfiguredCredentialHeaders } from "./auth-headers";

export { createLangChainChatModel } from "./bridge/utils";
export {
  redactPrivateToolResult,
  redactPrivatePromptBlocks,
} from "./observe/redact";
export {
  REASONING_CHARS_LIMIT,
  STREAM_IDLE_TIMEOUT_MS,
  STREAM_MAX_DURATION_MS,
} from "./bridge/stream-guards";
export type { LangChainModelExecutionConfig } from "./bridge/utils";
export { resolveThinkingMode } from "./thinking";
export { normalizeModelCallObservation } from "./observation/normalize";
export { finishReasonFromResponseMetadata } from "./normalize/finish-reason";
export type {
  ModelCallCost,
  ModelCallCostSource,
  ModelCallCostStatus,
  ModelCallDiagnostic,
  ModelCallIdentity,
  ModelCallObservation,
  ModelCallProvenance,
  ProviderReceipt,
  ProviderResponseAdapter,
} from "./observation/types";
export { getProviderResponseAdapter } from "./adapters/providers/registry";
export { ProviderReceiptPendingError } from "./adapters/providers/orcarouter/receipt";

export { createOpenAICompatibleProvider } from "./providers/openai-compatible";
export { createDeepInfraProvider } from "./providers/deepinfra";
export { createSiliconflowCNProvider } from "./providers/siliconflow-cn";

export type { TtsAudioTranscoder } from "./tts/types";

export type {
  AsrAudioPreparer,
  AsrAudioSource,
  AsrLimits,
  AsrSilence,
  NormalizedAsrAudio,
} from "./asr/types";

export type {
  AsrAudioInput,
  AsrResponseFormat,
  AsrSegment,
  AsrTimestampGranularity,
  AsrTranscribeInput,
  AsrTranscribeResult,
  AsrWord,
  ByokCredentialsInput,
  ChatCompleteInput,
  ChatCompleteResult,
  ChatStreamEvent,
  ChatStreamInput,
  CustomByokProviderConfig,
  EmbedBatchInput,
  EmbedBatchResult,
  EmbedInput,
  EmbedResult,
  GatewayErrorCode,
  GatewayErrorData,
  GatewayExecutionInput,
  GatewayExecutionMode,
  GatewayOperation,
  GatewayProviderConfig,
  LangChainChatModelLike,
  LangChainEmbeddingsLike,
  LangChainFactories,
  LangChainRerankerLike,
  GatewayRequestMetadata,
  GeneratedImage,
  ImageAspectRatio,
  ImageGenerateInput,
  ImageGenerationEndpoint,
  ImageGenerationRequestConfig,
  ImageGenerationSizing,
  ImageGenerationTargetConfig,
  ImageGenerateResult,
  ImageQuality,
  ImageResponseFormat,
  ImageStyle,
  MessageRole,
  ModelGateway,
  ModelGatewayConfig,
  ModelKind,
  ModelRouteConfig,
  ModelRouteTarget,
  ObserveSink,
  ObserveGenerationEnd,
  ModelCapabilities,
  ModelCapabilityRule,
  ObserveGenerationError,
  ObserveGenerationStart,
  ObserveRawCaptureMode,
  ObserveSpan,
  ProviderRoutingConfig,
  ProviderRoutingSort,
  ProviderRoutingSortBy,
  ProviderKind,
  RequestOptions,
  ResolvedGatewayProviderConfig,
  ResolvedModelGatewayConfig,
  ResolvedModelRouteConfig,
  ResolvedRequestTarget,
  RerankInput,
  RerankItem,
  RerankResult,
  ReasoningEffort,
  RouteDecision,
  RoutingStrategy,
  StrictJsonSchemaFallbackReason,
  StructuredOutputConfig,
  StructuredOutputDiagnostics,
  StructuredOutputMechanism,
  StreamGuardThresholds,
  ThinkingConfig,
  ToolBindingOptions,
  ToolCall,
  ToolChoice,
  ToolDefinition,
  TtsResponseFormat,
  TtsSpeechInput,
  TtsSpeechResult,
  UsageInfo,
} from "./types";
