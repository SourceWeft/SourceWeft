import { readAgentRunStop, readAgentRunProgress } from "@sourceweft/contracts";
import { workspaceService } from "../../workspace";
import {
  anchorAnswerCitations,
  createCitationEmbedder,
  createCitationRecords,
  replaceCitationRecords,
} from "../../citations";
import {
  buildGatewayAuditMetadata,
  recordGatewayOperationEvent,
} from "../../content/model-gateway-audit";
import { consumeSourceWeftContextCompressionReport } from "../agent/middleware/context-compression";
import {
  createMessageRecord,
  findMessageRecord,
  updateMessageRecord,
} from "../message-repository";
import { computeTurnProviderCost } from "./cost";
import { summarizeRetrievalCalls } from "./retrieval-summary";
import {
  preserveTraceMetadata,
  reasoningSegmentsWithoutText,
} from "./trace-metadata";
import { projectReasoning } from "./reasoning-state";
import {
  boundReasoningRenderBlocks,
  boundSnapshotReasoning,
} from "../durable/reasoning-bounds";
import type { FinalizeThreadTurnInput } from "./types";

export function preserveAssistantMetadataForContinuation(input: {
  existingMetadata?: Record<string, unknown> | null;
  nextMetadata: Record<string, unknown>;
}) {
  return preserveTraceMetadata(input);
}

export function appendAssistantContinuationContent(input: {
  existingContent?: string | null;
  nextContent: string;
}) {
  const existingContent = input.existingContent?.trimEnd() ?? "";
  const nextContent = input.nextContent.trim();
  if (!existingContent) {
    return nextContent;
  }
  if (!nextContent) {
    return existingContent;
  }
  if (nextContent.startsWith(existingContent)) {
    return nextContent;
  }
  if (existingContent.endsWith(nextContent)) {
    return existingContent;
  }

  const maxOverlap = Math.min(existingContent.length, nextContent.length);
  for (let length = maxOverlap; length > 0; length -= 1) {
    if (existingContent.endsWith(nextContent.slice(0, length))) {
      return `${existingContent}${nextContent.slice(length)}`;
    }
  }

  return `${existingContent}\n${nextContent}`;
}

export async function finalizeThreadTurn(input: FinalizeThreadTurnInput) {
  const { prepared, retrieval } = input;
  const preflightCreditsConsumed = prepared.preflightBilling.reduce(
    (sum, item) => sum + item.consumedCredits,
    0,
  );
  const meteredLlmCalls = input.meteredLlmCalls ?? [];
  const meteredLlmCreditsConsumed = meteredLlmCalls.reduce(
    (sum, item) => sum + item.consumedCredits,
    0,
  );
  const contextCompression = consumeSourceWeftContextCompressionReport(
    prepared.userMessage.id,
  ) ?? {
    enabled: false,
    contextEditingEnabled: false,
    toolPruned: false,
    summarized: false,
    summaryModelAlias: null,
    estimatedInputTokensBefore: null,
    estimatedInputTokensAfter: null,
    retainedMessageCount: null,
    triggerReason: "not_recorded",
    prunedToolCount: 0,
    contextLength: 0,
    usableInputTokens: 0,
  };
  const {
    providerCostUsd,
    pricingSnapshot,
    costSource,
    missingPriceComponents,
  } = await computeTurnProviderCost({ calls: meteredLlmCalls });

  await recordGatewayOperationEvent({
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    userId: prepared.userId,
    threadId: prepared.thread.id,
    messageId: prepared.userMessage.id,
    feature: "chat",
    operation: input.operation,
    modelKind: "chat",
    modelAlias: prepared.modelAlias,
    profileAlias: prepared.profileAlias,
    llm: input.llm,
    provider: input.provider ?? null,
    routeDecision: input.routeDecision,
    usage: input.usage,
    providerCostUsd,
    traceId: prepared.traceContext?.traceId ?? prepared.userMessage.id,
    success: true,
    latencyMs: input.latencyMs,
    attributes: {
      pricingSnapshot,
      costSource,
      missingPriceComponents,
      retrievalCalls: summarizeRetrievalCalls(input.retrievalCalls),
    },
  });

  const totalCreditsConsumed =
    meteredLlmCreditsConsumed + preflightCreditsConsumed;
  // 谁问谁付: report the balance from the org that was actually billed (a guest's
  // own personal org, not the host team) so we never materialize a spurious
  // account for the actor in the workspace's team.
  const billingTeamId = await workspaceService.resolveBillingOrganizationId({
    workspaceId: prepared.workspace.id,
    userId: prepared.userId,
    workspaceOrganizationId: prepared.workspace.organizationId,
  });
  const billingState = await input.billing.getExecutionState(
    billingTeamId,
    prepared.userId,
  );
  const billing =
    billingState.kind === "metered"
      ? {
          teamId: billingTeamId,
          consumedCredits: meteredLlmCreditsConsumed,
          availableCredits: billingState.availableCredits,
          consumedThisCycle: billingState.consumedThisCycle,
          idempotencyReplayed: meteredLlmCalls.some(
            (call) => call.billing?.idempotencyReplayed === true,
          ),
        }
      : undefined;

  const existingAssistantMessage = input.assistantMessageId
    ? await findMessageRecord({
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        messageId: input.assistantMessageId,
      })
    : null;
  const existingThreadRun =
    existingAssistantMessage?.metadata?.threadRun &&
    typeof existingAssistantMessage.metadata.threadRun === "object" &&
    !Array.isArray(existingAssistantMessage.metadata.threadRun)
      ? (existingAssistantMessage.metadata.threadRun as Record<string, unknown>)
      : {};
  const existingDurationMs =
    typeof existingThreadRun.durationMs === "number" &&
    Number.isFinite(existingThreadRun.durationMs)
      ? existingThreadRun.durationMs
      : 0;
  const accumulatedDurationMs = existingDurationMs + input.latencyMs;

  const assistantContent = input.assistantMessageId
    ? appendAssistantContinuationContent({
        existingContent: existingAssistantMessage?.content,
        nextContent: input.assistantContent,
      })
    : input.assistantContent;
  const citationRecords = input.citations.map((citation, index) => ({
    citationKey: citation.citation,
    referenceKey: citation.chunkId,
    sourceId: citation.sourceId,
    sourceTitle: citation.sourceTitle,
    documentId: citation.documentId,
    chunkId:
      citation.externalUri || citation.fileReference ? null : citation.chunkId,
    fileReference: citation.fileReference,
    chunkNo: citation.chunkNo,
    excerpt: citation.excerpt,
    quoteText: citation.quoteText,
    rank: index + 1,
    score: citation.score,
    externalUri: citation.externalUri,
    content: citation.content,
  }));
  const anchors = await anchorAnswerCitations({
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
    answerText: assistantContent,
    citations: citationRecords,
    embedTexts: createCitationEmbedder({
      billing: input.billing,
      teamId: billingTeamId,
      workspaceId: prepared.workspace.id,
      userId: prepared.userId,
      threadId: prepared.thread.id,
      scopeId: `${input.assistantMessageId ?? prepared.userMessage.id}:citation-anchoring`,
    }),
  });
  // The message metadata is what the chat UI reads, so the supporting
  // passage travels with each used citation. Only the offsets are copied; the
  // quote is read back from the cited content.
  const withAnchor = <T extends { citation: string }>(citation: T) => {
    const anchor = anchors.get(citation.citation);
    if (!anchor) return citation;
    return {
      ...citation,
      support: anchor.support,
      ...(anchor.support === "strong"
        ? {
            startChar: anchor.startChar!,
            endChar: anchor.endChar!,
            spanText: anchor.quoteText!,
          }
        : {}),
    };
  };
  const anchoredCitations = input.citations.map(withAnchor);
  const anchoredAvailableCitations = (
    input.availableCitations ?? input.citations
  ).map(withAnchor);

  const nextAssistantMetadata = {
    ...(input.assistantMetadata ?? {}),
    threadRun: {
      ...existingThreadRun,
      completedAt: new Date().toISOString(),
      durationMs: accumulatedDurationMs,
    },
    userMessageId: prepared.userMessage.id,
    sourceUserMessageId: prepared.userMessage.id,
    traceId: prepared.traceContext?.traceId ?? prepared.userMessage.id,
    providerCostUsd,
    costSource,
    missingPriceComponents,
    billingFinalizerSkipped: true,
    billingFinalizerSkipReason: "llm_call_level_metering",
    meteredLlmCalls,
    meteredLlmCreditsConsumed,
    billingSkipped:
      meteredLlmCalls.length === 0 ||
      meteredLlmCalls.every((call) => call.billingStatus === "skipped"),
    billingSkipReason:
      meteredLlmCalls.length === 0
        ? "no_metered_llm_calls"
        : meteredLlmCalls.every((call) => call.billingStatus === "skipped")
          ? (meteredLlmCalls
              .map((call) => call.skipReason)
              .find((reason): reason is string => Boolean(reason)) ??
            "llm_calls_skipped")
          : null,
    billedBy: meteredLlmCalls
      .map((call) => call.billedBy)
      .find((billedBy) => billedBy && billedBy !== "skipped"),
    preflightBilling: prepared.preflightBilling,
    preflightCreditsConsumed,
    modelAlias: prepared.modelAlias,
    profileAlias: prepared.profileAlias,
    agentMode: prepared.agentMode,
    ...onScreenAssistantMetadata(prepared),
    agentCheckpoint: input.agentCheckpoint ?? {
      beforeInput: null,
      beforeAssistant: null,
      resume: null,
      final: null,
    },
    finishReason: input.finishReason,
    agentRunStop: readAgentRunStop(input.agentRunStop) ?? undefined,
    agentRunProgress: readAgentRunProgress(input.agentRunProgress) ?? undefined,
    usage: input.usage,
    // The runtime text is unbounded; every terminal writer projects it through
    // the snapshot bound so the reasoningWrite CAS sees one string per
    // revision (see durable/reasoning-bounds.ts).
    ...projectReasoning({
      run: prepared.reasoningRun,
      text: boundSnapshotReasoning(input.reasoning),
      terminal: true,
    }),
    reasoningSegments: reasoningSegmentsWithoutText(input.reasoningSegments),
    traceParts: input.traceParts,
    traceEvents: Array.isArray(input.assistantMetadata?.traceEvents)
      ? input.assistantMetadata.traceEvents
      : undefined,
    contextCompression,
    versionOf: prepared.assistantMessageParentId,
    gateway: buildGatewayAuditMetadata({
      llm: input.llm,
      provider: input.provider ?? undefined,
      routeDecision: input.routeDecision,
    }),
    toolCalls: input.toolCalls.map(serializeToolCallForMessage),
    ...(input.renderBlocks && input.renderBlocks.length > 0
      ? { renderBlocks: boundReasoningRenderBlocks(input.renderBlocks) }
      : {}),
    thinkingSteps: input.thinkingSteps,
    retrieval: {
      embeddingProfileId: retrieval?.profile.id ?? null,
      vectorStrategy: retrieval?.planner.strategy ?? null,
      annIndexUsed: retrieval?.planner.annIndexUsed ?? null,
      citations: anchoredCitations,
      availableCitations: anchoredAvailableCitations,
    },
  };
  const assistantMetadata = preserveAssistantMetadataForContinuation({
    existingMetadata: existingAssistantMessage?.metadata,
    nextMetadata: nextAssistantMetadata,
  });

  const assistantMessage = input.assistantMessageId
    ? await updateMessageRecord({
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        messageId: input.assistantMessageId,
        content: assistantContent,
        model: input.modelForMessage || prepared.modelAlias,
        creditsConsumed: totalCreditsConsumed,
        metadata: assistantMetadata,
      })
    : await createMessageRecord({
        teamId: prepared.workspace.organizationId,
        workspaceId: prepared.workspace.id,
        threadId: prepared.thread.id,
        parentMessageId: prepared.assistantMessageParentId,
        role: "assistant",
        content: assistantContent,
        createdBy: null,
        model: input.modelForMessage || prepared.modelAlias,
        creditsConsumed: totalCreditsConsumed,
        metadata: assistantMetadata,
      });

  if (!assistantMessage) {
    throw new Error("Failed to finalize assistant message");
  }

  const persistCitations = input.assistantMessageId
    ? replaceCitationRecords
    : createCitationRecords;
  await persistCitations({
    teamId: prepared.workspace.organizationId,
    workspaceId: prepared.workspace.id,
    threadId: prepared.thread.id,
    messageId: assistantMessage.id,
    anchors,
    citations: citationRecords,
  });

  return {
    assistantMessage,
    billing,
  };
}

function serializeToolCallForMessage(
  call: FinalizeThreadTurnInput["toolCalls"][number],
) {
  return {
    id: call.id,
    tool: call.tool,
    ...(call.mcpDisplay ? { mcpDisplay: call.mcpDisplay } : {}),
    input: call.input,
    output: call.output,
    status: call.status,
    latencyMs: call.latencyMs,
    error: call.error,
    sequence: call.sequence,
    ...(call.approvalState ? { approvalState: call.approvalState } : {}),
    ...(call.approvalConfirmationId
      ? { approvalConfirmationId: call.approvalConfirmationId }
      : {}),
  };
}

/**
 * What this generation had on screen and whether it could read the page
 * beside the side panel (Issue #793). Kept on its assistant message, where a
 * resume reads them back: a refresh may have changed them since the question,
 * so the user message's copy can be stale. Server-side only; the client view
 * drops both (`withoutServerOnlyMessageMetadata`).
 */
function onScreenAssistantMetadata(
  prepared: Pick<
    FinalizeThreadTurnInput["prepared"],
    "onScreenRequest" | "pageReadBinding"
  >,
) {
  return {
    onScreen: prepared.onScreenRequest ?? undefined,
    currentPageRead: prepared.pageReadBinding ?? { bound: false, wants: [] },
  };
}

export const testExports = {
  onScreenAssistantMetadata,
  serializeToolCallForMessage,
  appendAssistantContinuationContent,
  preserveAssistantMetadataForContinuation,
};
