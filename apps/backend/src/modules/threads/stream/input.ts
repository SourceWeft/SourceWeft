import { extractImagePartsFromContentJson } from "../turn/message-image-parts";
import { randomUUID } from "node:crypto";
import type { OnScreen, ToolApprovalResume } from "@sourceweft/contracts";
import { isAgentToolDomain } from "@sourceweft/agent-tool-registry";
import { stableJsonStringify } from "../../connectors/json-compare";
import { ContentError } from "../../content/errors";
import {
  onScreenFromMessage,
  pageReadBindingFromMessage,
} from "../../on-screen-context/message";
import { dedupeSourceIds } from "../../sources/source-ids";
import {
  collapseSupersededMessages,
  filterMessagesBeforeEditAnchor,
  isContextExcludedMessage,
  resolveAgentCheckpointMetadata,
  resolveMentionedSourceIdsFromMessage,
  resolveSkillIdsFromMessage,
  resolveSourceIdsFromMessage,
  resolveTurnOptionsToolsFromMessage,
  resolveThreadTurnContext,
} from "../turn/context";
import { normalizeSkillIds } from "../../skills/selection";
import { listMessageRecordsByThread } from "../message-repository";
import type { StreamThreadEventInput } from "../turn/service";
import type {
  AgentCheckpointMetadata,
  AgentCheckpointRef,
} from "../turn/types";
import { extractWebPagePartsFromContentJson } from "../turn/message-web-page-parts";
import type {
  EditThreadInput,
  RefreshThreadInput,
  ResumeThreadInput,
} from "./types";
import { toObjectRecord } from "../../../shared/records";

function shouldUseSubmittedEditImages(input: {
  images?: EditThreadInput["images"];
  imagesProvided?: boolean;
}) {
  return input.imagesProvided === true;
}

function shouldUseSubmittedEditWebPages(input: { webPagesProvided?: boolean }) {
  return input.webPagesProvided === true;
}

function getMessageMetadataRecord(message: {
  metadata?: unknown;
}): Record<string, unknown> {
  return message.metadata &&
    typeof message.metadata === "object" &&
    !Array.isArray(message.metadata)
    ? (message.metadata as Record<string, unknown>)
    : {};
}

function getStringField(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function resolveRequestToolsWithSnapshot(input: {
  requestTools: StreamThreadEventInput["tools"];
  userMessage: Parameters<typeof resolveTurnOptionsToolsFromMessage>[0];
}) {
  return (
    input.requestTools ?? resolveTurnOptionsToolsFromMessage(input.userMessage)
  );
}

function resolveSnapshotTools(input: {
  userMessage: Parameters<typeof resolveTurnOptionsToolsFromMessage>[0];
}) {
  return resolveTurnOptionsToolsFromMessage(input.userMessage);
}

function resolveSkillIdsForTools(input: {
  tools: StreamThreadEventInput["tools"];
  userMessage: Parameters<typeof resolveSkillIdsFromMessage>[0];
}) {
  return input.tools
    ? normalizeSkillIds(input.tools.skillIds)
    : resolveSkillIdsFromMessage(input.userMessage);
}

function resolveToolConfirmationResumeCheckpoint(
  checkpoint: AgentCheckpointMetadata | null,
) {
  const resumeCheckpoint =
    checkpoint?.resume ??
    checkpoint?.beforeAssistant ??
    checkpoint?.final ??
    null;

  if (!resumeCheckpoint) {
    throw new ContentError(
      409,
      "THREAD_CONFIRMATION_CHECKPOINT_MISSING",
      "Tool confirmation checkpoint is missing.",
    );
  }

  return resumeCheckpoint;
}

type ConnectorActionResumeRef = NonNullable<
  NonNullable<ToolApprovalResume["sourceweft"]>["connectorActions"]
>[number];

type SandboxActionResumeRef = NonNullable<
  NonNullable<ToolApprovalResume["sourceweft"]>["sandboxActions"]
>[number];

type McpActionResumeRef = NonNullable<
  NonNullable<ToolApprovalResume["sourceweft"]>["mcpActions"]
>[number];

function extractApprovedConnectorActionsFromMessage(message: {
  metadata?: unknown;
}): ConnectorActionResumeRef[] {
  const metadata = getMessageMetadataRecord(message);
  const toolCalls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : [];
  const actions: ConnectorActionResumeRef[] = [];

  for (const toolCall of toolCalls) {
    const toolCallRecord = toObjectRecord(toolCall);
    const output = toObjectRecord(toolCallRecord?.output);
    if (
      output?.type !== "tool_confirmation_request" ||
      output.status !== "approved"
    ) {
      continue;
    }

    const action = toObjectRecord(output.action);
    const execution = toObjectRecord(output.execution);
    const executor = toObjectRecord(execution?.executor);
    if (executor?.kind !== "connector_action_run") {
      continue;
    }

    const connectorId = getStringField(executor, "connectorId");
    const actionRunId = getStringField(executor, "actionRunId");
    const toolName =
      getStringField(action, "toolName") ??
      getStringField(toolCallRecord, "tool");
    if (!connectorId || !actionRunId || !toolName) {
      continue;
    }

    const preview = toObjectRecord(output.preview);
    const requestJson = toObjectRecord(preview?.requestJson);
    actions.push({
      actionRunId,
      connectorId,
      toolName,
      ...(requestJson ? { requestJson } : {}),
    });
  }

  return actions;
}

function extractApprovedMcpActionsFromMessage(message: {
  metadata?: unknown;
}): McpActionResumeRef[] {
  const metadata = getMessageMetadataRecord(message);
  const toolCalls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : [];
  const actions: McpActionResumeRef[] = [];

  for (const toolCall of toolCalls) {
    const toolCallRecord = toObjectRecord(toolCall);
    const output = toObjectRecord(toolCallRecord?.output);
    if (
      output?.type !== "tool_confirmation_request" ||
      output.status !== "approved"
    ) {
      continue;
    }

    const execution = toObjectRecord(output.execution);
    const executor = toObjectRecord(execution?.executor);
    if (executor?.kind !== "mcp_action_run") {
      continue;
    }

    const actionRunId = getStringField(executor, "actionRunId");
    // The LangChain tool name (`mcp__<serverKey>__<tool>`) — what the wrapped
    // tool resolves against — lives on the HITL sourceweft metadata and the
    // trace's `tool` field, NOT on `action.toolName` (which carries the lossy
    // normalizedToolName that would never match the bound tool).
    const sourceweft = toObjectRecord(execution?.sourceweft);
    const toolName =
      getStringField(sourceweft, "toolName") ??
      getStringField(toolCallRecord, "tool");
    if (!actionRunId || !toolName) {
      continue;
    }

    // Match the redacted args the action run persists, mirroring the wrapped
    // tool's own redacted-vs-redacted comparison.
    const preview = toObjectRecord(output.preview);
    const requestJson =
      toObjectRecord(preview?.requestJson) ??
      toObjectRecord(toolCallRecord?.input);
    if (!requestJson) {
      continue;
    }
    actions.push({ actionRunId, toolName, requestJson });
  }

  return actions;
}

function extractApprovedSandboxActionsFromMessage(message: {
  id?: string;
  metadata?: unknown;
}): SandboxActionResumeRef[] {
  const metadata = getMessageMetadataRecord(message);
  const sourceUserMessageId =
    getStringField(metadata, "sourceUserMessageId") ??
    getStringField(metadata, "userMessageId");
  const toolCalls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : [];
  const actions: SandboxActionResumeRef[] = [];

  for (const toolCall of toolCalls) {
    const toolCallRecord = toObjectRecord(toolCall);
    const output = toObjectRecord(toolCallRecord?.output);
    const action = toObjectRecord(output?.action);
    const execution = toObjectRecord(output?.execution);
    const sourceweft = toObjectRecord(execution?.sourceweft);
    const toolName =
      getStringField(action, "toolName") ??
      getStringField(toolCallRecord, "tool");
    if (!toolName || !isAgentToolDomain(toolName, "sandbox")) {
      continue;
    }

    const outputApproved =
      output?.type === "tool_confirmation_request" &&
      output.status === "approved";
    const traceApproved = toolCallRecord?.approvalState === "approved";
    if (!outputApproved && !traceApproved) {
      continue;
    }

    const toolCallId =
      getStringField(sourceweft, "toolCallId") ??
      getStringField(toolCallRecord, "approvalConfirmationId") ??
      getStringField(toolCallRecord, "id");
    const preview = toObjectRecord(output?.preview);
    const requestJson =
      toObjectRecord(preview?.requestJson) ??
      toObjectRecord(toolCallRecord?.input);
    if (!toolCallId || !requestJson) {
      continue;
    }

    actions.push({
      toolCallId,
      toolName,
      requestJson,
      ...(getStringField(output, "id")
        ? { confirmationId: getStringField(output, "id")! }
        : {}),
      ...(getStringField(sourceweft, "hitlInterruptId")
        ? { hitlInterruptId: getStringField(sourceweft, "hitlInterruptId")! }
        : {}),
      ...(sourceUserMessageId ? { sourceUserMessageId } : {}),
      ...(message.id ? { sourceAssistantMessageId: message.id } : {}),
    });
  }

  return actions;
}

function resumeIdentityFromSandboxAction(action: SandboxActionResumeRef) {
  return {
    confirmationId: action.confirmationId,
    hitlInterruptId: action.hitlInterruptId,
    sourceUserMessageId: action.sourceUserMessageId,
    sourceAssistantMessageId: action.sourceAssistantMessageId,
  };
}

function sandboxActionMatchesResumeIdentity(input: {
  action: SandboxActionResumeRef;
  resume: ToolApprovalResume;
}) {
  const sourceweft = input.resume.sourceweft;
  if (!sourceweft) {
    return false;
  }
  const identity = resumeIdentityFromSandboxAction(input.action);
  if (
    sourceweft.sourceAssistantMessageId &&
    identity.sourceAssistantMessageId &&
    sourceweft.sourceAssistantMessageId !== identity.sourceAssistantMessageId
  ) {
    return false;
  }
  if (
    sourceweft.sourceUserMessageId &&
    identity.sourceUserMessageId &&
    sourceweft.sourceUserMessageId !== identity.sourceUserMessageId
  ) {
    return false;
  }
  if (
    sourceweft.confirmationId &&
    identity.confirmationId &&
    sourceweft.confirmationId !== identity.confirmationId
  ) {
    return false;
  }
  if (
    sourceweft.hitlInterruptId &&
    identity.hitlInterruptId &&
    sourceweft.hitlInterruptId !== identity.hitlInterruptId
  ) {
    return false;
  }
  return Boolean(
    (sourceweft.confirmationId &&
      identity.confirmationId === sourceweft.confirmationId) ||
    (sourceweft.hitlInterruptId &&
      identity.hitlInterruptId === sourceweft.hitlInterruptId),
  );
}

function resumeHasSandboxIdentity(resume: ToolApprovalResume) {
  const sourceweft = resume.sourceweft;
  return Boolean(
    sourceweft?.confirmationId ||
    sourceweft?.hitlInterruptId ||
    sourceweft?.sourceUserMessageId ||
    sourceweft?.sourceAssistantMessageId,
  );
}

function selectLegacySandboxActionsForResume(input: {
  priorSandboxActions: SandboxActionResumeRef[];
  resume: ToolApprovalResume;
}) {
  const existingSandboxActions = input.resume.sourceweft?.sandboxActions ?? [];
  if (existingSandboxActions.length > 0) {
    if (!resumeHasSandboxIdentity(input.resume)) {
      return existingSandboxActions;
    }
    return existingSandboxActions.filter((action) =>
      sandboxActionMatchesResumeIdentity({
        action,
        resume: input.resume,
      }),
    );
  }
  return input.priorSandboxActions.filter((action) =>
    sandboxActionMatchesResumeIdentity({
      action,
      resume: input.resume,
    }),
  );
}

function mergeToolApprovalResumeActions(input: {
  priorConnectorActions: ConnectorActionResumeRef[];
  priorMcpActions?: McpActionResumeRef[];
  priorSandboxActions: SandboxActionResumeRef[];
  resume: ToolApprovalResume;
}): ToolApprovalResume {
  const priorMcpActions = input.priorMcpActions ?? [];
  const existingActions = input.resume.sourceweft?.connectorActions ?? [];
  const existingMcpActions = input.resume.sourceweft?.mcpActions ?? [];
  const selectedSandboxActions = selectLegacySandboxActionsForResume({
    priorSandboxActions: input.priorSandboxActions,
    resume: input.resume,
  });
  const mergedActions: ConnectorActionResumeRef[] = [];
  const mergedMcpActions: McpActionResumeRef[] = [];
  const mergedSandboxActions: SandboxActionResumeRef[] = [];
  const seen = new Set<string>();
  const seenMcp = new Set<string>();
  const seenSandbox = new Set<string>();

  for (const action of [...input.priorConnectorActions, ...existingActions]) {
    const key = `${action.connectorId}:${action.actionRunId}:${action.toolName}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    mergedActions.push(action);
  }

  for (const action of selectedSandboxActions) {
    const key = `${action.toolName}:${action.toolCallId}:${stableJsonStringify(
      action.requestJson,
    )}`;
    if (seenSandbox.has(key)) {
      continue;
    }
    seenSandbox.add(key);
    mergedSandboxActions.push(action);
  }

  for (const action of [...priorMcpActions, ...existingMcpActions]) {
    const key = `${action.toolName}:${action.actionRunId}`;
    if (seenMcp.has(key)) {
      continue;
    }
    seenMcp.add(key);
    mergedMcpActions.push(action);
  }

  if (
    mergedActions.length === 0 &&
    mergedMcpActions.length === 0 &&
    mergedSandboxActions.length === 0 &&
    !input.resume.sourceweft?.hitlInterruptId
  ) {
    return input.resume;
  }

  return {
    ...input.resume,
    sourceweft: {
      ...(input.resume.sourceweft ?? {}),
      ...(mergedActions.length > 0 ? { connectorActions: mergedActions } : {}),
      ...(mergedMcpActions.length > 0 ? { mcpActions: mergedMcpActions } : {}),
      ...(mergedSandboxActions.length > 0
        ? { sandboxActions: mergedSandboxActions }
        : {}),
    },
  };
}

async function resolveFallbackEditBaseCheckpoint(input: {
  workspace: Awaited<ReturnType<typeof resolveThreadTurnContext>>["workspace"];
  thread: Awaited<ReturnType<typeof resolveThreadTurnContext>>["thread"];
  latestUserMessageId: string;
}): Promise<AgentCheckpointRef | null> {
  return resolveEditBaseCheckpointFromMessages({
    latestUserMessageId: input.latestUserMessageId,
    messages: await listMessageRecordsByThread({
      teamId: input.workspace.organizationId,
      workspaceId: input.workspace.id,
      threadId: input.thread.id,
    }),
  });
}

function resolveEditBaseCheckpointFromMessages(input: {
  latestUserMessageId: string;
  messages: Awaited<ReturnType<typeof listMessageRecordsByThread>>;
}): AgentCheckpointRef | null {
  const messages = collapseSupersededMessages(
    filterMessagesBeforeEditAnchor({
      anchorUserMessageId: input.latestUserMessageId,
      messages: input.messages,
    }),
  ).filter((message) => !isContextExcludedMessage(message));

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") {
      continue;
    }

    const checkpoint = resolveAgentCheckpointMetadata(message);
    if (checkpoint?.final) {
      return checkpoint.final;
    }
  }

  return null;
}

/**
 * "This" in the question still means the preview that was open when it was
 * asked; the side panel, page title included, is wherever the person asks
 * again from (their own request, never the stored one). Someone else
 * refreshing a shared chat never had that preview open, so it is left out.
 */
function refreshedOnScreen(
  userMessage: { metadata?: unknown; createdBy: string | null },
  requested: OnScreen | undefined,
  userId: string,
): OnScreen | undefined {
  const viewing =
    userMessage.createdBy === userId
      ? onScreenFromMessage(userMessage.metadata)?.viewing
      : undefined;
  const sidePanel = requested?.sidePanel;
  return viewing || sidePanel
    ? { ...(viewing ? { viewing } : {}), ...(sidePanel ? { sidePanel } : {}) }
    : undefined;
}

/**
 * A resume continues one generation, so it takes the on-screen facts that
 * generation used (its assistant message): a refresh may have come from
 * another side panel, and the question's own copy is then stale. Messages
 * from before that was recorded fall back to the question's. The preview and
 * the title of the page beside the panel (design 5.8) were the sender's own,
 * so someone else resuming the turn gets neither, and the sender gets only the
 * title their question was sent with; the rest of the side panel stays, since
 * the paused tool's binding depends on it.
 */
function resumedOnScreen(input: {
  userMessage: { metadata?: unknown; createdBy: string | null };
  assistantMessage: { metadata?: unknown };
  userId: string;
}): OnScreen | undefined {
  const asked = onScreenFromMessage(input.userMessage.metadata);
  const stored = onScreenFromMessage(input.assistantMessage.metadata) ?? asked;
  if (!stored) return undefined;
  const isSender = input.userMessage.createdBy === input.userId;
  const viewing = isSender ? stored.viewing : undefined;
  // Only the question's own title is known to be the sender's: a refresh may
  // have rewritten the generation's record, and who ran it is not stored. So
  // a title from there is kept only when it is the question's own.
  const title = stored.sidePanel?.page?.title;
  const keepTitle =
    isSender && title !== undefined && title === asked?.sidePanel?.page?.title;
  const sidePanel =
    stored.sidePanel && !keepTitle
      ? { version: stored.sidePanel.version, canRead: stored.sidePanel.canRead }
      : stored.sidePanel;
  return viewing || sidePanel
    ? { ...(viewing ? { viewing } : {}), ...(sidePanel ? { sidePanel } : {}) }
    : undefined;
}

export async function resolveRefreshThreadStreamInput(
  input: RefreshThreadInput,
): Promise<StreamThreadEventInput> {
  const { latestUserMessage, latestAssistantMessage } =
    await resolveThreadTurnContext(input);

  if (!latestUserMessage || !latestAssistantMessage) {
    throw new ContentError(
      400,
      "THREAD_REFRESH_NOT_AVAILABLE",
      "No completed assistant response available to refresh",
    );
  }

  const originalMentionedSourceIds =
    resolveMentionedSourceIdsFromMessage(latestUserMessage);
  const originalSourceIds = resolveSourceIdsFromMessage(latestUserMessage);
  const mentionedSourceIds =
    originalMentionedSourceIds.length > 0
      ? originalMentionedSourceIds
      : dedupeSourceIds(input.mentionedSourceIds);
  const sourceIds =
    originalSourceIds.length > 0
      ? originalSourceIds
      : dedupeSourceIds(input.sourceIds);
  const tools = resolveRequestToolsWithSnapshot({
    requestTools: input.tools,
    userMessage: latestUserMessage,
  });
  const skillIds = resolveSkillIdsForTools({
    tools,
    userMessage: latestUserMessage,
  });
  const checkpoint = resolveAgentCheckpointMetadata(latestAssistantMessage);
  const refreshRunThreadId = `thread:${input.threadId}:refresh:${latestUserMessage.id}:${latestAssistantMessage.id}:${input.idempotencyKey ?? randomUUID()}`;

  return {
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    userId: input.userId,
    localCaller: input.localCaller,
    content: latestUserMessage.content,
    existingImageParts: extractImagePartsFromContentJson(
      latestUserMessage.contentJson,
    ),
    existingWebPageParts: extractWebPagePartsFromContentJson(
      latestUserMessage.contentJson,
    ),
    mentionedSourceIds,
    sourceIds,
    tools: tools ? { ...tools, skillIds } : { skillIds },
    command: input.command,
    invocation: input.invocation,
    timezone: input.timezone,
    onScreen: refreshedOnScreen(
      latestUserMessage,
      input.onScreen,
      input.userId,
    ),
    idempotencyKey: input.idempotencyKey,
    llm: input.llm,
    image: input.image,
    vision: input.vision,
    imageProfileAlias: input.imageProfileAlias,
    visionProfileAlias: input.visionProfileAlias,
    existingUserMessage: latestUserMessage,
    assistantMessageParentId: latestAssistantMessage.id,
    assistantMessageId: null,
    refreshAgentStepBudget: true,
    agentMode: checkpoint?.beforeInput ? "fork" : "continue",
    agentBaseCheckpoint: checkpoint?.beforeInput ?? null,
    agentRunThreadId: refreshRunThreadId,
    toolApprovalResume: null,
    failurePersistence: "persist-error-turn",
    mcpInstallIds: input.mcpInstallIds,
  };
}

export async function resolveResumeThreadStreamInput(
  input: ResumeThreadInput,
): Promise<StreamThreadEventInput> {
  const { latestUserMessage, latestAssistantMessage } =
    await resolveThreadTurnContext({
      ...input,
      assistantMessageId: input.assistantMessageId,
    });

  if (!latestUserMessage || !latestAssistantMessage) {
    throw new ContentError(
      400,
      "THREAD_RESUME_NOT_AVAILABLE",
      "No interrupted assistant response available to resume",
    );
  }

  // End on a waiting question records it unanswered and stops the turn; a
  // late answer (another tab, a stale panel) must not revive it.
  if (
    (input.toolApprovalResume?.askUser ||
      input.toolApprovalResume?.currentPage) &&
    toObjectRecord(latestAssistantMessage.metadata)?.isCancelled === true
  ) {
    throw new ContentError(
      409,
      "USER_QUESTION_ENDED",
      "This question was ended and can no longer be answered",
    );
  }

  const checkpoint = resolveAgentCheckpointMetadata(latestAssistantMessage);
  const resumeCheckpoint = resolveToolConfirmationResumeCheckpoint(checkpoint);

  const originalMentionedSourceIds =
    resolveMentionedSourceIdsFromMessage(latestUserMessage);
  const originalSourceIds = resolveSourceIdsFromMessage(latestUserMessage);
  const mentionedSourceIds =
    originalMentionedSourceIds.length > 0
      ? originalMentionedSourceIds
      : dedupeSourceIds(input.mentionedSourceIds);
  const sourceIds =
    originalSourceIds.length > 0
      ? originalSourceIds
      : dedupeSourceIds(input.sourceIds);
  const tools = resolveSnapshotTools({
    userMessage: latestUserMessage,
  });
  const skillIds = resolveSkillIdsForTools({
    tools,
    userMessage: latestUserMessage,
  });
  const resumeRunThreadId = `thread:${input.threadId}:resume:${latestUserMessage.id}:${latestAssistantMessage.id}:${input.idempotencyKey ?? randomUUID()}`;
  const toolApprovalResume = mergeToolApprovalResumeActions({
    priorConnectorActions: extractApprovedConnectorActionsFromMessage(
      latestAssistantMessage,
    ),
    priorMcpActions: extractApprovedMcpActionsFromMessage(
      latestAssistantMessage,
    ),
    priorSandboxActions: extractApprovedSandboxActionsFromMessage(
      latestAssistantMessage,
    ),
    resume: input.toolApprovalResume,
  });

  return {
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    userId: input.userId,
    localCaller: input.localCaller,
    content: latestUserMessage.content,
    existingImageParts: extractImagePartsFromContentJson(
      latestUserMessage.contentJson,
    ),
    existingWebPageParts: extractWebPagePartsFromContentJson(
      latestUserMessage.contentJson,
    ),
    mentionedSourceIds,
    sourceIds,
    tools: tools ? { ...tools, skillIds } : { skillIds },
    command: input.command,
    invocation: input.invocation,
    timezone: input.timezone,
    onScreen: resumedOnScreen({
      userMessage: latestUserMessage,
      assistantMessage: latestAssistantMessage,
      userId: input.userId,
    }),
    recordedPageRead: pageReadBindingFromMessage(
      latestAssistantMessage.metadata,
    ),
    idempotencyKey: input.idempotencyKey,
    llm: input.llm,
    image: input.image,
    vision: input.vision,
    imageProfileAlias: input.imageProfileAlias,
    visionProfileAlias: input.visionProfileAlias,
    existingUserMessage: latestUserMessage,
    assistantMessageParentId: latestAssistantMessage.parentMessageId,
    assistantMessageId: input.assistantMessageId,
    agentMode: "replay",
    agentBaseCheckpoint: resumeCheckpoint,
    agentRunThreadId: resumeRunThreadId,
    toolApprovalResume,
    failurePersistence: "persist-error-turn",
    mcpInstallIds: input.mcpInstallIds,
  };
}

export async function resolveEditThreadStreamInput(
  input: EditThreadInput,
): Promise<StreamThreadEventInput> {
  const { workspace, thread, latestUserMessage, latestAssistantMessage } =
    await resolveThreadTurnContext(input);

  if (!latestUserMessage) {
    throw new ContentError(
      400,
      "THREAD_EDIT_NOT_AVAILABLE",
      "No user message available to edit",
    );
  }

  const requestedMentionedSourceIds = dedupeSourceIds(input.mentionedSourceIds);
  const mentionedSourceIds =
    requestedMentionedSourceIds.length > 0
      ? requestedMentionedSourceIds
      : resolveMentionedSourceIdsFromMessage(latestUserMessage);
  const requestedSourceIds = dedupeSourceIds(input.sourceIds);
  const sourceIds =
    requestedSourceIds.length > 0
      ? requestedSourceIds
      : resolveSourceIdsFromMessage(latestUserMessage);
  const tools = resolveRequestToolsWithSnapshot({
    requestTools: input.tools,
    userMessage: latestUserMessage,
  });
  const skillIds = resolveSkillIdsForTools({
    tools,
    userMessage: latestUserMessage,
  });
  const agentBaseCheckpoint = await resolveFallbackEditBaseCheckpoint({
    workspace,
    thread,
    latestUserMessageId: latestUserMessage.id,
  });

  return {
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    userId: input.userId,
    localCaller: input.localCaller,
    content: input.content,
    ...(shouldUseSubmittedEditImages(input) ? { images: input.images } : {}),
    existingImageParts: !shouldUseSubmittedEditImages(input)
      ? extractImagePartsFromContentJson(latestUserMessage.contentJson)
      : undefined,
    ...(shouldUseSubmittedEditWebPages(input)
      ? { webPages: input.webPages }
      : {}),
    existingWebPageParts: !shouldUseSubmittedEditWebPages(input)
      ? extractWebPagePartsFromContentJson(latestUserMessage.contentJson)
      : undefined,
    mentionedSourceIds,
    sourceIds,
    tools: tools ? { ...tools, skillIds } : { skillIds },
    command: input.command,
    invocation: input.invocation,
    timezone: input.timezone,
    onScreen: input.onScreen,
    idempotencyKey: input.idempotencyKey,
    llm: input.llm,
    image: input.image,
    vision: input.vision,
    imageProfileAlias: input.imageProfileAlias,
    visionProfileAlias: input.visionProfileAlias,
    userMessageParentId: latestUserMessage.id,
    assistantMessageParentId: latestAssistantMessage?.id ?? null,
    agentMode: "fork",
    agentBaseCheckpoint,
    agentRunThreadId: `thread:${input.threadId}:edit:${latestUserMessage.id}:${input.idempotencyKey ?? randomUUID()}`,
    contextAnchorUserMessageId: latestUserMessage.id,
    failurePersistence: "persist-error-turn",
    mcpInstallIds: input.mcpInstallIds,
  };
}

export const testExports = {
  extractApprovedConnectorActionsFromMessage,
  extractApprovedMcpActionsFromMessage,
  extractApprovedSandboxActionsFromMessage,
  getMessageMetadataRecord,
  mergeToolApprovalResumeActions,
  mergeToolApprovalResumeConnectorActions: mergeToolApprovalResumeActions,
  resolveEditBaseCheckpointFromMessages,
  resolveFallbackEditBaseCheckpoint,
  resolveResumeThreadStreamInput,
  resolveToolConfirmationResumeCheckpoint,
  shouldUseSubmittedEditImages,
};
