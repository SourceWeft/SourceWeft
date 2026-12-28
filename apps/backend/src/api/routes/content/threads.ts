import {
  resolveLocalCaller,
  resolveCreationContext,
} from "../../../modules/devices/access";
import type { Hono } from "hono";
import {
  createPersonaRequestSchema,
  createThreadRequestSchema,
  createThreadShareRequestSchema,
  endThreadQuestionsRequestSchema,
  listThreadMessagesRequestSchema,
  archiveThreadRequestSchema,
  renameThreadRequestSchema,
  exportThreadRequestSchema,
  searchThreadsRequestSchema,
  listThreadsRequestSchema,
  startThreadTurnRequestSchema,
  streamThreadRequestSchema,
  threadRunStatusSchema,
  type StreamThreadRequest,
  type ThreadRunSummary,
  updatePersonaRequestSchema,
  updateThreadChatPreferencesRequestSchema,
  updateThreadModelSettingsRequestSchema,
  updateThreadShareRequestSchema,
  updateThreadVisibilityRequestSchema,
  listSavedNotesRequestSchema,
  setMemoryEnabledRequestSchema,
} from "@sourceweft/contracts";
import {
  contentThreadService,
  durableChatRunService,
  contentThreadStreamService,
  endPendingQuestions,
  parseDurableChatRunKey,
  getRunApprovalPauseState,
} from "../../../modules/threads";
import type {
  EditThreadInput,
  RefreshThreadInput,
  ResumeThreadInput,
  StreamThreadEventInput,
} from "../../../modules/threads";
import { threadShareService } from "../../../modules/threads/share/service";
import type { ShareMutationResult } from "../../../modules/sharing";
import { listSavedNotes, saveAnswerAsNote } from "../../../modules/notes";
import { contentDispositionAttachment } from "../../../modules/threads/export/file-name";
import { exportThread } from "../../../modules/threads/export/service";
import { THREAD_TITLE_GENERATE_JOB } from "../../../modules/content/queue";
import { presentJobState } from "../../../shared/job-status";
import { jobsQueue } from "../../../shared/queue";
import {
  getSessionUserId,
  requireSession,
} from "../../middleware/auth-session";
import { ApiError, ApiResponse } from "../../response/api-response";
import {
  createSseResponse,
  ensureObjectBody,
  requireRouteParam,
} from "./helpers";

/** `not_found` hides existence from callers who lack access to the chat. */
function unwrapThreadShareResult<T>(result: ShareMutationResult<T>): T {
  if (result.ok) {
    return result.value;
  }
  if (result.reason === "forbidden") {
    throw new ApiError(
      403,
      "SHARE_FORBIDDEN",
      "Only the chat's creator or a workspace admin can share it.",
    );
  }
  if (result.reason === "creator_suspended") {
    throw new ApiError(
      409,
      "SHARE_CREATOR_SUSPENDED",
      "This link was created by a suspended account. Remove it and share again.",
    );
  }
  throw new ApiError(404, "THREAD_NOT_FOUND", "Thread not found");
}

type DurableThreadRequestInput =
  | StreamThreadEventInput
  | RefreshThreadInput
  | ResumeThreadInput
  | EditThreadInput;
type StreamThreadRequestData = StreamThreadRequest;
type ResumeRequestData = StreamThreadRequestData & {
  assistantMessageId: string;
  toolApprovalResume: ResumeThreadInput["toolApprovalResume"];
};

function legacyStreamModelSettings(input: StreamThreadRequestData): {
  imageProfileAlias?: string | null;
  visionProfileAlias?: string | null;
} {
  const settings = input.modelSettings;
  return {
    ...(settings && "imageProfileAlias" in settings
      ? { imageProfileAlias: settings.imageProfileAlias }
      : {}),
    ...(settings && "visionProfileAlias" in settings
      ? { visionProfileAlias: settings.visionProfileAlias }
      : {}),
  };
}

function assertResumeRequestData(
  data: StreamThreadRequestData,
): asserts data is ResumeRequestData {
  if (!data.assistantMessageId || !data.toolApprovalResume) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "resume mode requires assistantMessageId and toolApprovalResume",
    );
  }
}

function buildResumeThreadInput(input: {
  workspaceId: string;
  threadId: string;
  userId: string;
  data: StreamThreadRequestData;
  localCaller?: import("../../../modules/devices/access").LocalExecutionCaller;
  idempotencyKey?: string;
}): ResumeThreadInput {
  assertResumeRequestData(input.data);
  return {
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    userId: input.userId,
    mentionedSourceIds: input.data.mentionedSourceIds,
    sourceIds: input.data.sourceIds,
    sourceSelectionRevision: input.data.sourceSelectionRevision,
    tools: input.data.tools,
    command: input.data.command,
    invocation: input.data.invocation,
    timezone: input.data.timezone,
    userMessageId: input.data.userMessageId,
    assistantMessageId: input.data.assistantMessageId,
    idempotencyKey: input.idempotencyKey ?? input.data.idempotencyKey,
    llm: input.data.llm,
    image: input.data.image,
    vision: input.data.vision,
    ...legacyStreamModelSettings(input.data),
    toolApprovalResume: input.data.toolApprovalResume,
    localCaller: input.localCaller,
    mcpInstallIds: input.data.mcpInstallIds,
  };
}

export function presentThreadRunSummary(run: {
  id: string;
  idempotencyKey: string;
  status: string;
  mode: "send" | "refresh" | "edit" | "resume";
  userId: string;
  userMessageId: string | null;
  assistantMessageId: string | null;
  snapshotJson?: Record<string, unknown>;
}): ThreadRunSummary {
  const approval = getRunApprovalPauseState({
    snapshotJson: run.snapshotJson ?? {},
  });
  // Report the run's real state. Collapsing unknown values to "queued" used to
  // make a finished run look like it was still waiting to start.
  const parsedStatus = threadRunStatusSchema.safeParse(run.status);
  const status = parsedStatus.success ? parsedStatus.data : "queued";
  return {
    id: run.id,
    idempotencyKey: run.idempotencyKey,
    status,
    mode: run.mode,
    userId: run.userId,
    userMessageId: run.userMessageId,
    assistantMessageId: run.assistantMessageId,
    ...(status === "waiting_for_approval"
      ? {
          approvalRequestedAt: approval.requestedAt,
          approvalExpiresAt: approval.expiresAt,
        }
      : {}),
  };
}

function assertJobStringField(data: unknown, field: string, expected: string) {
  const actual =
    data && typeof data === "object"
      ? (data as Record<string, unknown>)[field]
      : undefined;
  if (actual !== expected) {
    throw new ApiError(404, "JOB_NOT_FOUND", "Job not found");
  }
}

/** "true" and "false" become booleans; anything else is left to fail validation. */
function parseBooleanQuery(value: string | undefined) {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

export function registerThreadRoutes(app: Hono) {
  app.get("/threads", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsedQuery = listThreadsRequestSchema.safeParse({
      cursor: c.req.query("cursor"),
      limit: c.req.query("limit")
        ? Number.parseInt(c.req.query("limit") as string, 10)
        : undefined,
      archived: parseBooleanQuery(c.req.query("archived")),
      pinned: parseBooleanQuery(c.req.query("pinned")),
    });
    if (!parsedQuery.success) {
      throw ApiError.validation(
        parsedQuery.error.flatten() as Record<string, unknown>,
      );
    }
    if (parsedQuery.data.archived && parsedQuery.data.pinned) {
      throw ApiError.validation({
        formErrors: ["archived and pinned cannot be combined"],
      });
    }

    const result = await contentThreadService.listThreads({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      limit: parsedQuery.data.limit,
      cursor: parsedQuery.data.cursor,
      archived: parsedQuery.data.archived,
      pinned: parsedQuery.data.pinned,
    });

    return ApiResponse.success(c, result);
  });

  // Registered before `/threads/:id` so "search" is never read as an id.
  app.get("/threads/search", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = searchThreadsRequestSchema.safeParse({
      q: c.req.query("q") ?? "",
      limit: c.req.query("limit")
        ? Number.parseInt(c.req.query("limit") as string, 10)
        : undefined,
    });
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.searchThreads({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      q: parsed.data.q,
      limit: parsed.data.limit,
    });

    return ApiResponse.success(c, result);
  });

  // A download, not JSON: the Markdown itself, or a zip when it has images.
  app.get("/threads/:id/export", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = exportThreadRequestSchema.safeParse({
      locale: c.req.query("locale"),
      timeZone: c.req.query("timeZone"),
    });
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await exportThread({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      locale: parsed.data.locale,
      timeZone: parsed.data.timeZone,
    });

    c.header("Cache-Control", "no-store");
    c.header(
      "Content-Disposition",
      contentDispositionAttachment(result.fileName),
    );
    if (result.kind === "markdown") {
      c.header("Content-Type", "text/markdown; charset=utf-8");
      return c.body(result.text);
    }
    c.header("Content-Type", "application/zip");
    return c.body(result.stream);
  });

  app.post("/threads", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = createThreadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const localCaller = await resolveLocalCaller(
      session.user.id,
      session.session.id,
      c.req.header("X-Local-Proof"),
    );
    const executionTarget = await resolveCreationContext(
      session.user.id,
      localCaller,
      parsed.data.creationContextId,
      parsed.data.executionTarget,
    );
    const result = await contentThreadService.createThread({
      creationId: parsed.data.creationContextId,
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      title: parsed.data.title,
      executionTarget,
      modelSettings: parsed.data.modelSettings,
      chatPreferences: parsed.data.chatPreferences,
      parentThreadId: parsed.data.parentThreadId,
      personaId: parsed.data.personaId,
    });

    return ApiResponse.success(c, result, 201);
  });

  app.get("/personas", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.listPersonas({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.post("/personas", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = createPersonaRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const { sourceId, ...overrides } = parsed.data;
    const result = await contentThreadService.createPersona({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      sourceId,
      overrides,
    });

    return ApiResponse.success(c, result, 201);
  });

  app.patch("/personas/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = updatePersonaRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.updatePersona({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      personaId: requireRouteParam(c, "id"),
      patch: parsed.data,
    });

    return ApiResponse.success(c, result);
  });

  app.delete("/personas/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.deletePersona({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      personaId: requireRouteParam(c, "id"),
    });

    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id/children", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.listChildThreads({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.post("/threads/start-turn", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = startThreadTurnRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const content = parsed.data.content?.trim() ?? "";
    const images = parsed.data.images ?? [];
    const webPages = parsed.data.webPages ?? [];
    if (!content && images.length === 0 && webPages.length === 0) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "content, images or webPages is required",
      );
    }

    const durableKey = parseDurableChatRunKey(parsed.data.idempotencyKey ?? "");
    if (durableKey?.kind !== "run") {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "valid idempotencyKey is required",
      );
    }

    const localCaller = await resolveLocalCaller(
      session.user.id,
      session.session.id,
      c.req.header("X-Local-Proof"),
    );
    const executionTarget = await resolveCreationContext(
      session.user.id,
      localCaller,
      parsed.data.creationContextId,
      parsed.data.executionTarget,
    );
    const result = await contentThreadService.startThreadTurn({
      localCaller,
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      title: parsed.data.title,
      executionTarget,
      modelSettings: parsed.data.modelSettings,
      chatPreferences: parsed.data.chatPreferences,
      content,
      images,
      webPages: parsed.data.webPages,
      mentionedSourceIds: parsed.data.mentionedSourceIds,
      sourceIds: parsed.data.sourceIds,
      sourceSelectionRevision: parsed.data.sourceSelectionRevision,
      tools: parsed.data.tools,
      command: parsed.data.command,
      invocation: parsed.data.invocation,
      timezone: parsed.data.timezone,
      onScreen: parsed.data.onScreen,
      idempotencyKey: durableKey.idempotencyKey,
      llm: parsed.data.llm,
      image: parsed.data.image,
      vision: parsed.data.vision,
      ...legacyStreamModelSettings(parsed.data),
    });

    return ApiResponse.success(
      c,
      { thread: result.thread, run: presentThreadRunSummary(result.run) },
      201,
    );
  });

  app.get("/threads/chat-preferences/bootstrap", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.getInitialChatPreferences({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.getThread({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.delete("/threads/:id", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.deleteThread({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.patch("/threads/:id/model-settings", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = updateThreadModelSettingsRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.updateThreadModelSettings({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      llmProfileAlias: parsed.data.llmProfileAlias,
      imageProfileAlias: parsed.data.imageProfileAlias,
      visionProfileAlias: parsed.data.visionProfileAlias,
    });

    return ApiResponse.success(c, result);
  });

  app.patch("/threads/:id/chat-preferences", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = updateThreadChatPreferencesRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.updateThreadChatPreferences({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      chatPreferences: parsed.data,
    });

    return ApiResponse.success(c, result);
  });

  app.patch("/threads/:id/archive", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = archiveThreadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.setThreadArchived({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      archived: parsed.data.archived,
    });

    return ApiResponse.success(c, result);
  });

  app.patch("/threads/:id/title", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = renameThreadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.renameThread({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      title: parsed.data.title,
    });

    return ApiResponse.success(c, result);
  });

  for (const [method, pinned] of [
    ["put", true],
    ["delete", false],
  ] as const) {
    app[method]("/threads/:id/pin", async (c) => {
      const session = await requireSession(c);
      if (!session) {
        throw ApiError.unauthorized();
      }

      const result = await contentThreadService.setThreadPinned({
        workspaceId: requireRouteParam(c, "workspaceId"),
        threadId: requireRouteParam(c, "id"),
        userId: getSessionUserId(session),
        pinned,
      });

      return ApiResponse.success(c, result);
    });
  }

  app.put("/threads/:id/memory", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => null));
    const parsed = setMemoryEnabledRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.setThreadMemoryEnabled({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      enabled: parsed.data.enabled,
    });

    return ApiResponse.success(c, result);
  });

  app.patch("/threads/:id/visibility", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({})));
    const parsed = updateThreadVisibilityRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await contentThreadService.updateThreadVisibility({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      visibility: parsed.data.visibility,
    });

    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await threadShareService.getThreadShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, { share: unwrapThreadShareResult(result) });
  });

  app.post("/threads/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = createThreadShareRequestSchema.safeParse(
      ensureObjectBody(await c.req.json().catch(() => ({}))),
    );
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await threadShareService.shareThread({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      noindex: parsed.data.noindex,
    });

    return ApiResponse.success(
      c,
      { share: unwrapThreadShareResult(result) },
      201,
    );
  });

  app.patch("/threads/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const parsed = updateThreadShareRequestSchema.safeParse(
      ensureObjectBody(await c.req.json().catch(() => ({}))),
    );
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await threadShareService.updateThreadShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      noindex: parsed.data.noindex,
    });

    return ApiResponse.success(c, { share: unwrapThreadShareResult(result) });
  });

  app.delete("/threads/:id/share", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await threadShareService.revokeThreadShare({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, { revoked: unwrapThreadShareResult(result) });
  });

  app.get("/messages/:messageId/citations/:rank", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const rank = Number.parseInt(c.req.param("rank"), 10);
    if (!Number.isFinite(rank) || rank <= 0) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "rank must be a positive integer",
      );
    }

    const result = await contentThreadService.getCitationDetail({
      workspaceId: requireRouteParam(c, "workspaceId"),
      messageId: requireRouteParam(c, "messageId"),
      rank,
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.post("/messages/notes", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => null));
    const parsed = listSavedNotesRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const result = await listSavedNotes({
      workspaceId: requireRouteParam(c, "workspaceId"),
      userId: getSessionUserId(session),
      messageIds: parsed.data.messageIds,
    });

    return ApiResponse.success(c, result);
  });

  app.post("/messages/:messageId/note", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await saveAnswerAsNote({
      workspaceId: requireRouteParam(c, "workspaceId"),
      messageId: requireRouteParam(c, "messageId"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.get("/messages/:messageId/images/:imageId/file", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.getMessageImageFile({
      workspaceId: requireRouteParam(c, "workspaceId"),
      messageId: requireRouteParam(c, "messageId"),
      imageId: requireRouteParam(c, "imageId"),
      userId: getSessionUserId(session),
    });

    c.header("Content-Type", result.contentType);
    c.header(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    );
    c.header("Cache-Control", "private, max-age=60");
    return c.body(result.body);
  });

  app.get("/threads/:id/messages", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const result = await contentThreadService.listThreadMessages({
      ...(() => {
        const parsed = listThreadMessagesRequestSchema.safeParse({
          cursor: c.req.query("cursor"),
          after: c.req.query("after"),
          include: c.req.query("include"),
          limit: c.req.query("limit"),
        });
        if (!parsed.success) {
          throw ApiError.validation(
            parsed.error.flatten() as Record<string, unknown>,
          );
        }
        return parsed.data;
      })(),
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    });

    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id/active-run", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const input = {
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
    };
    const run = await durableChatRunService.findActiveRun(input);

    return ApiResponse.success(c, {
      threadRun: run ? presentThreadRunSummary(run) : null,
      latestFailure: run
        ? null
        : await durableChatRunService.findLatestMessageLessFailure(input),
    });
  });

  // End on a waiting `askUser` question: record it unanswered and stop the
  // turn, without calling the model again (Cancel answers and continues).
  app.post("/threads/:id/questions/end", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }
    const parsed = endThreadQuestionsRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }
    const result = await endPendingQuestions({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      ...parsed.data,
    });
    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id/room", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    // Authorization happens inside openThreadRoom (before the generator starts),
    // so a non-viewer gets a clean 404 rather than a half-open event-stream.
    const abortController = new AbortController();
    const stream = await contentThreadService.openThreadRoom({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      signal: abortController.signal,
    });

    c.header("Content-Type", "text/event-stream");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("Connection", "keep-alive");
    c.header("X-Accel-Buffering", "no");
    // Aborting on cancel lets the room generator unwind and unsubscribe at once
    // instead of lingering until its next heartbeat.
    return c.body(
      createSseResponse(stream, {
        onCancel: () => abortController.abort(),
      }),
    );
  });

  app.post("/threads/:id/typing", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({}))) as {
      typing?: unknown;
    };
    await contentThreadService.emitTyping({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      typing: body.typing === true,
    });
    // Same envelope whether the ping was broadcast or rate-dropped.
    return ApiResponse.success(c, { ok: true });
  });

  app.post("/threads/:id/presence/identities", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => ({}))) as {
      userIds?: unknown;
    };
    const userIds = Array.isArray(body.userIds)
      ? body.userIds
          .filter((id): id is string => typeof id === "string")
          .slice(0, 200)
      : [];

    const result = await contentThreadService.resolveThreadPresenceIdentities({
      workspaceId: requireRouteParam(c, "workspaceId"),
      threadId: requireRouteParam(c, "id"),
      userId: getSessionUserId(session),
      userIds,
    });
    return ApiResponse.success(c, result);
  });

  app.get("/threads/:id/title-job/:jobId", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const workspaceId = requireRouteParam(c, "workspaceId");
    const threadId = requireRouteParam(c, "id");
    const userId = getSessionUserId(session);
    const job = await jobsQueue.getJob(requireRouteParam(c, "jobId"));
    if (!job || job.name !== THREAD_TITLE_GENERATE_JOB) {
      throw new ApiError(404, "JOB_NOT_FOUND", "Job not found");
    }

    assertJobStringField(job.data, "workspaceId", workspaceId);
    assertJobStringField(job.data, "threadId", threadId);
    assertJobStringField(job.data, "userId", userId);

    return ApiResponse.success(
      c,
      presentJobState({
        id: String(job.id),
        type: job.name,
        state: await job.getState(),
        createdAtMs: job.timestamp,
        processedAtMs: job.processedOn,
        finishedAtMs: job.finishedOn,
        progress: job.progress,
        returnvalue: job.returnvalue,
        failedReason: job.failedReason,
      }),
    );
  });

  app.post("/threads/:id/stream", async (c) => {
    const session = await requireSession(c);
    if (!session) {
      throw ApiError.unauthorized();
    }

    const body = ensureObjectBody(await c.req.json().catch(() => null));
    const workspaceId = requireRouteParam(c, "workspaceId");
    const threadId = requireRouteParam(c, "id");
    const userId = getSessionUserId(session);
    const bodyRecord = body as Record<string, unknown>;
    const rawIdempotencyKey =
      typeof bodyRecord.idempotencyKey === "string"
        ? bodyRecord.idempotencyKey.trim()
        : "";
    const durableKey = parseDurableChatRunKey(rawIdempotencyKey);
    if (durableKey?.kind === "stop") {
      const result = await durableChatRunService.stopRunAndReturn({
        workspaceId,
        threadId,
        userId,
        idempotencyKeyWithStopSuffix: rawIdempotencyKey,
      });

      return ApiResponse.success(c, result);
    }

    const existingDurableRun =
      durableKey?.kind === "run"
        ? await durableChatRunService.findRun({
            workspaceId,
            threadId,
            userId,
            idempotencyKey: durableKey.idempotencyKey,
          })
        : null;

    const parsed = streamThreadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    const localCaller = await resolveLocalCaller(
      session.user.id,
      session.session.id,
      c.req.header("X-Local-Proof"),
    );
    const mode = parsed.data.mode ?? "send";
    const imagesProvided = Object.hasOwn(body, "images");
    const images = parsed.data.images ?? [];
    const webPagesProvided = Object.hasOwn(body, "webPages");
    // Left undefined when absent: an edit keeps the stored pages then.
    const webPages = parsed.data.webPages;

    if (parsed.data.toolApprovalResume && mode !== "resume") {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "toolApprovalResume requires resume mode",
      );
    }

    if (
      !existingDurableRun &&
      (mode === "send" || mode === "edit") &&
      !parsed.data.content &&
      images.length === 0 &&
      !webPages?.length
    ) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "content, images or webPages is required for send/edit mode",
      );
    }

    if (!existingDurableRun) {
      const { requireLocalConversationReady } =
        await import("../../../modules/devices/availability");
      await requireLocalConversationReady({
        workspaceId,
        threadId,
        userId,
        localCaller,
      });
    }

    if (durableKey?.kind === "run") {
      if (existingDurableRun) {
        if (parsed.data.stream === false) {
          const result = await durableChatRunService.getRunResult({
            workspaceId,
            threadId,
            userId,
            idempotencyKey: durableKey.idempotencyKey,
          });
          return ApiResponse.success(c, result);
        }

        const stream = durableChatRunService.attachRunEvents({
          workspaceId,
          threadId,
          userId,
          idempotencyKey: durableKey.idempotencyKey,
        });
        c.header("Content-Type", "text/event-stream");
        c.header("Cache-Control", "no-cache, no-transform");
        c.header("Connection", "keep-alive");
        c.header("X-Accel-Buffering", "no");
        return c.body(createSseResponse(stream, { cancel: "detach" }));
      }

      const request: DurableThreadRequestInput =
        mode === "resume"
          ? buildResumeThreadInput({
              workspaceId,
              threadId,
              userId,
              localCaller,
              idempotencyKey: durableKey.idempotencyKey,
              data: parsed.data,
            })
          : mode === "refresh"
            ? {
                workspaceId,
                threadId,
                userId,
                localCaller,
                content: "",
                mentionedSourceIds: parsed.data.mentionedSourceIds,
                sourceIds: parsed.data.sourceIds,
                sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                tools: parsed.data.tools,
                command: parsed.data.command,
                invocation: parsed.data.invocation,
                timezone: parsed.data.timezone,
                onScreen: parsed.data.onScreen,
                userMessageId: parsed.data.userMessageId,
                assistantMessageId: parsed.data.assistantMessageId,
                idempotencyKey: durableKey.idempotencyKey,
                llm: parsed.data.llm,
                image: parsed.data.image,
                vision: parsed.data.vision,
                ...legacyStreamModelSettings(parsed.data),
                mcpInstallIds: parsed.data.mcpInstallIds,
              }
            : mode === "edit"
              ? {
                  workspaceId,
                  threadId,
                  userId,
                  localCaller,
                  content: parsed.data.content ?? "",
                  imagesProvided,
                  images,
                  webPagesProvided,
                  webPages,
                  mentionedSourceIds: parsed.data.mentionedSourceIds,
                  sourceIds: parsed.data.sourceIds,
                  sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                  tools: parsed.data.tools,
                  command: parsed.data.command,
                  invocation: parsed.data.invocation,
                  timezone: parsed.data.timezone,
                  onScreen: parsed.data.onScreen,
                  userMessageId: parsed.data.userMessageId,
                  assistantMessageId: parsed.data.assistantMessageId,
                  idempotencyKey: durableKey.idempotencyKey,
                  llm: parsed.data.llm,
                  image: parsed.data.image,
                  vision: parsed.data.vision,
                  ...legacyStreamModelSettings(parsed.data),
                  mcpInstallIds: parsed.data.mcpInstallIds,
                }
              : {
                  workspaceId,
                  threadId,
                  userId,
                  localCaller,
                  content: parsed.data.content ?? "",
                  images,
                  webPages,
                  mentionedSourceIds: parsed.data.mentionedSourceIds,
                  sourceIds: parsed.data.sourceIds,
                  sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                  tools: parsed.data.tools,
                  command: parsed.data.command,
                  invocation: parsed.data.invocation,
                  timezone: parsed.data.timezone,
                  onScreen: parsed.data.onScreen,
                  idempotencyKey: durableKey.idempotencyKey,
                  llm: parsed.data.llm,
                  image: parsed.data.image,
                  vision: parsed.data.vision,
                  ...legacyStreamModelSettings(parsed.data),
                  mcpInstallIds: parsed.data.mcpInstallIds,
                };
      await durableChatRunService.getOrCreateRun({
        workspaceId,
        threadId,
        userId,
        idempotencyKey: durableKey.idempotencyKey,
        mode,
        request,
      });

      if (parsed.data.stream === false) {
        const result = await durableChatRunService.getRunResult({
          workspaceId,
          threadId,
          userId,
          idempotencyKey: durableKey.idempotencyKey,
        });
        return ApiResponse.success(c, result);
      }

      const stream = durableChatRunService.attachRunEvents({
        workspaceId,
        threadId,
        userId,
        idempotencyKey: durableKey.idempotencyKey,
      });
      c.header("Content-Type", "text/event-stream");
      c.header("Cache-Control", "no-cache, no-transform");
      c.header("Connection", "keep-alive");
      c.header("X-Accel-Buffering", "no");
      return c.body(createSseResponse(stream, { cancel: "detach" }));
    }

    // Direct (non-durable) runs execute in this request, so the client hanging
    // up is the cancel: thread the request's own abort signal into the turn —
    // both the SSE door and the stream:false door below. The durable path gets
    // the same via Redis pub/sub → worker AbortController.
    const directRunOptions = { abortSignal: c.req.raw.signal };

    if (parsed.data.stream === false) {
      const result =
        mode === "resume"
          ? await contentThreadStreamService.resumeThread(
              buildResumeThreadInput({
                workspaceId,
                threadId,
                userId,
                localCaller,
                data: parsed.data,
              }),
              directRunOptions,
            )
          : mode === "refresh"
            ? await contentThreadStreamService.refreshThread(
                {
                  workspaceId,
                  threadId,
                  userId,
                  localCaller,
                  mentionedSourceIds: parsed.data.mentionedSourceIds,
                  sourceIds: parsed.data.sourceIds,
                  sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                  tools: parsed.data.tools,
                  command: parsed.data.command,
                  invocation: parsed.data.invocation,
                  timezone: parsed.data.timezone,
                  onScreen: parsed.data.onScreen,
                  userMessageId: parsed.data.userMessageId,
                  assistantMessageId: parsed.data.assistantMessageId,
                  idempotencyKey: parsed.data.idempotencyKey,
                  llm: parsed.data.llm,
                  image: parsed.data.image,
                  vision: parsed.data.vision,
                  ...legacyStreamModelSettings(parsed.data),
                  mcpInstallIds: parsed.data.mcpInstallIds,
                } satisfies RefreshThreadInput,
                directRunOptions,
              )
            : mode === "edit"
              ? await contentThreadStreamService.editThread(
                  {
                    workspaceId,
                    threadId,
                    userId,
                    localCaller,
                    content: parsed.data.content ?? "",
                    imagesProvided,
                    images,
                    webPagesProvided,
                    webPages,
                    mentionedSourceIds: parsed.data.mentionedSourceIds,
                    sourceIds: parsed.data.sourceIds,
                    sourceSelectionRevision:
                      parsed.data.sourceSelectionRevision,
                    tools: parsed.data.tools,
                    command: parsed.data.command,
                    invocation: parsed.data.invocation,
                    timezone: parsed.data.timezone,
                    onScreen: parsed.data.onScreen,
                    userMessageId: parsed.data.userMessageId,
                    assistantMessageId: parsed.data.assistantMessageId,
                    idempotencyKey: parsed.data.idempotencyKey,
                    llm: parsed.data.llm,
                    image: parsed.data.image,
                    vision: parsed.data.vision,
                    ...legacyStreamModelSettings(parsed.data),
                    mcpInstallIds: parsed.data.mcpInstallIds,
                  } satisfies EditThreadInput,
                  directRunOptions,
                )
              : await contentThreadStreamService.streamThread(
                  {
                    workspaceId,
                    threadId,
                    userId,
                    localCaller,
                    content: parsed.data.content ?? "",
                    images,
                    webPages,
                    mentionedSourceIds: parsed.data.mentionedSourceIds,
                    sourceIds: parsed.data.sourceIds,
                    sourceSelectionRevision:
                      parsed.data.sourceSelectionRevision,
                    tools: parsed.data.tools,
                    command: parsed.data.command,
                    invocation: parsed.data.invocation,
                    timezone: parsed.data.timezone,
                    onScreen: parsed.data.onScreen,
                    idempotencyKey: parsed.data.idempotencyKey,
                    llm: parsed.data.llm,
                    image: parsed.data.image,
                    vision: parsed.data.vision,
                    ...legacyStreamModelSettings(parsed.data),
                    mcpInstallIds: parsed.data.mcpInstallIds,
                  },
                  directRunOptions,
                );

      return ApiResponse.success(c, result);
    }
    const stream =
      mode === "resume"
        ? contentThreadStreamService.resumeThreadEvents(
            buildResumeThreadInput({
              workspaceId,
              threadId,
              userId,
              localCaller,
              data: parsed.data,
            }),
            directRunOptions,
          )
        : mode === "refresh"
          ? contentThreadStreamService.refreshThreadEvents(
              {
                workspaceId,
                threadId,
                userId,
                localCaller,
                mentionedSourceIds: parsed.data.mentionedSourceIds,
                sourceIds: parsed.data.sourceIds,
                sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                tools: parsed.data.tools,
                command: parsed.data.command,
                invocation: parsed.data.invocation,
                timezone: parsed.data.timezone,
                onScreen: parsed.data.onScreen,
                userMessageId: parsed.data.userMessageId,
                assistantMessageId: parsed.data.assistantMessageId,
                idempotencyKey: parsed.data.idempotencyKey,
                llm: parsed.data.llm,
                image: parsed.data.image,
                vision: parsed.data.vision,
                ...legacyStreamModelSettings(parsed.data),
                mcpInstallIds: parsed.data.mcpInstallIds,
              } satisfies RefreshThreadInput,
              directRunOptions,
            )
          : mode === "edit"
            ? contentThreadStreamService.editThreadEvents(
                {
                  workspaceId,
                  threadId,
                  userId,
                  localCaller,
                  content: parsed.data.content ?? "",
                  imagesProvided,
                  images,
                  webPagesProvided,
                  webPages,
                  mentionedSourceIds: parsed.data.mentionedSourceIds,
                  sourceIds: parsed.data.sourceIds,
                  sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                  tools: parsed.data.tools,
                  command: parsed.data.command,
                  invocation: parsed.data.invocation,
                  timezone: parsed.data.timezone,
                  onScreen: parsed.data.onScreen,
                  userMessageId: parsed.data.userMessageId,
                  assistantMessageId: parsed.data.assistantMessageId,
                  idempotencyKey: parsed.data.idempotencyKey,
                  llm: parsed.data.llm,
                  image: parsed.data.image,
                  vision: parsed.data.vision,
                  ...legacyStreamModelSettings(parsed.data),
                  mcpInstallIds: parsed.data.mcpInstallIds,
                } satisfies EditThreadInput,
                directRunOptions,
              )
            : contentThreadStreamService.streamThreadEvents(
                {
                  workspaceId,
                  threadId,
                  userId,
                  localCaller,
                  content: parsed.data.content ?? "",
                  images,
                  webPages,
                  mentionedSourceIds: parsed.data.mentionedSourceIds,
                  sourceIds: parsed.data.sourceIds,
                  sourceSelectionRevision: parsed.data.sourceSelectionRevision,
                  tools: parsed.data.tools,
                  command: parsed.data.command,
                  invocation: parsed.data.invocation,
                  timezone: parsed.data.timezone,
                  onScreen: parsed.data.onScreen,
                  idempotencyKey: parsed.data.idempotencyKey,
                  llm: parsed.data.llm,
                  image: parsed.data.image,
                  vision: parsed.data.vision,
                  ...legacyStreamModelSettings(parsed.data),
                  mcpInstallIds: parsed.data.mcpInstallIds,
                },
                directRunOptions,
              );

    c.header("Content-Type", "text/event-stream");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("Connection", "keep-alive");
    c.header("X-Accel-Buffering", "no");
    return c.body(createSseResponse(stream));
  });
}
