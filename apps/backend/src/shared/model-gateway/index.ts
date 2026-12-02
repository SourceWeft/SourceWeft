export {
  resolveGlobalModelGatewayConfigPath,
  syncGlobalModelGatewayConfig,
} from "./config-sync";
export { syncGlobalModelGatewayConfigAtStartup } from "./startup-sync";
export {
  listCustomByokProviders,
  resolveCustomByokProvider,
} from "./byok-provider-resolver";
/**
 * The unbilled accessors (`createAgentChatModel`, `getModelGatewayClient`) are
 * deliberately absent: reaching a model must go through withBilledModelGateway
 * so the call settles against a billing scope. `internal/raw.ts` is the one
 * sanctioned exception.
 */
export {
  ensureModelConfigAvailable,
  isGatewayProfileAliasGlobalReady,
  requireDefaultModelGatewayProfile,
  resolveModelGatewayProfile,
} from "./client";
export {
  MEMORY_PROFILE_ALIAS,
  isReservedMemoryProfileAlias,
} from "./memory-profile";
export {
  openBilledModelGateway,
  withBilledModelGateway,
} from "./billed-client";
export type { BilledModelGateway, BilledRequestOptions } from "./billed-client";
export { modelCatalog } from "./model-catalog/registry";
export { createAgentToolModelGatewayService } from "./agent-tool-client";
export type {
  AgentToolBilledGatewaySurface,
  AgentToolModelGatewayScope,
} from "./agent-tool-client";
export type {
  BillingIntent,
  CoveredReason,
  MeteredModelCallTrace,
  ModelUsageContext,
} from "./billing/context";
export type { BillingScope } from "./billing/scope";
export { BillingAdmissionError } from "./billing/admission";
export { isModelGatewayTimeout, ModelGatewayError } from "./errors";
export { resolveByokProviderRuntime } from "./runtime";
export { buildStandaloneGatewayConfig } from "./standalone";
export type { StandaloneProvider } from "./standalone";
export { resolveModelCapabilitiesFromLitellm } from "./sync-pricing";
export type {
  ModelGatewayProfileKind,
  RoutedGatewayConfig,
  RuntimeModelGatewayProfile,
} from "./types";

export { completeStructuredWithDefaultChat } from "./default-chat-structured";
export { completeEmbeddingBatch } from "./embedding-batch";
