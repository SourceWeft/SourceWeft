import type { Context, Hono } from "hono";
import {
  createMemoryRequestSchema,
  updateMemoryRequestSchema,
} from "@sourceweft/contracts/memory";
import {
  clearMemories,
  forgetMemory,
  listMemories,
  resolveMemoryProfile,
  restoreMemory,
  revertMemory,
  saveMemory,
  updateMemory,
  type MemoryActor,
  type MemoryWriteError,
} from "../../../modules/memory";
import { workspaceService } from "../../../modules/workspace";
import { requireContentWorkspace } from "../../../modules/workspace/guards";
import { toObjectRecord } from "../../../shared/records";
import {
  getSessionUserId,
  requireSession,
} from "../../middleware/auth-session";
import { ApiError, ApiResponse } from "../../response/api-response";
import { ensureObjectBody, requireRouteParam } from "./helpers";

const WRITE_ERRORS: Record<
  MemoryWriteError,
  { status: 400 | 404 | 409; message: string }
> = {
  LIMIT: { status: 409, message: "This memory list is full" },
  LOCKED: { status: 409, message: "This memory is locked" },
  SENSITIVE: {
    status: 400,
    message: "Passwords, keys and other credentials cannot be saved",
  },
  TOO_LONG: { status: 400, message: "This memory is too long" },
  EMPTY: { status: 400, message: "This memory is empty" },
  NOT_FOUND: { status: 404, message: "Memory not found" },
  STALE: {
    status: 409,
    message: "This memory has changed since; nothing was reverted",
  },
};

function writeError(code: MemoryWriteError) {
  const { status, message } = WRITE_ERRORS[code];
  return new ApiError(status, `MEMORY_${code}`, message);
}

/**
 * Whose memories a request is about: the signed-in person in the route
 * workspace. Nothing in the query or body can name anybody else.
 */
async function memoryActor(c: Context): Promise<MemoryActor> {
  const session = await requireSession(c);
  if (!session) throw ApiError.unauthorized();
  const userId = getSessionUserId(session);
  const workspace = await requireContentWorkspace({
    workspaceId: requireRouteParam(c, "workspaceId"),
    userId,
  });
  return {
    userId,
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
  };
}

async function jsonBody(c: Context) {
  return ensureObjectBody(await c.req.json().catch(() => null));
}

export function registerMemoryRoutes(app: Hono) {
  app.get("/memories", async (c) => {
    const actor = await memoryActor(c);
    const [memories, workspaceEnabled, memoryProfile] = await Promise.all([
      listMemories(actor),
      workspaceService.isMemoryEnabled(actor.workspaceId),
      // A failure resolving the profile/route readiness must not fail the list;
      // it only means automatic extraction is reported as unavailable.
      resolveMemoryProfile().catch(() => null),
    ]);
    return ApiResponse.success(c, {
      ...memories,
      workspaceEnabled,
      // Automatic extraction is available only when the deployment ships a
      // ready `memory-default` profile; otherwise the feature stays off.
      autoExtractAvailable: memoryProfile !== null,
    });
  });

  app.post("/memories", async (c) => {
    const actor = await memoryActor(c);
    const parsed = createMemoryRequestSchema.safeParse(await jsonBody(c));
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }
    const result = await saveMemory(actor, {
      content: parsed.data.content,
      scope: parsed.data.scope,
      origin: "manual",
    });
    if (!result.ok) throw writeError(result.code);
    return ApiResponse.success(
      c,
      { action: result.action, memory: result.memory },
      result.action === "added" ? 201 : 200,
    );
  });

  app.patch("/memories/:memoryId", async (c) => {
    const actor = await memoryActor(c);
    const parsed = updateMemoryRequestSchema.safeParse(await jsonBody(c));
    if (!parsed.success) {
      throw ApiError.validation(
        parsed.error.flatten() as Record<string, unknown>,
      );
    }
    const result = await updateMemory(actor, requireRouteParam(c, "memoryId"), {
      content: parsed.data.content,
      scope: parsed.data.scope,
      origin: "manual",
    });
    if (!result.ok) throw writeError(result.code);
    return ApiResponse.success(c, {
      action: result.action,
      memory: result.memory,
    });
  });

  app.delete("/memories", async (c) => {
    const deleted = await clearMemories(await memoryActor(c));
    return ApiResponse.success(c, { deleted });
  });

  app.delete("/memories/:memoryId", async (c) => {
    const actor = await memoryActor(c);
    const found = await forgetMemory(actor, requireRouteParam(c, "memoryId"));
    if (!found) throw writeError("NOT_FOUND");
    return ApiResponse.success(c, { ok: true });
  });

  app.post("/memories/:memoryId/restore", async (c) => {
    const actor = await memoryActor(c);
    const result = await restoreMemory(actor, requireRouteParam(c, "memoryId"));
    if (!result.ok) throw writeError(result.code);
    return ApiResponse.success(c, { ok: true });
  });

  app.post("/memories/:memoryId/revert", async (c) => {
    const actor = await memoryActor(c);
    // An optional `versionId` keys the revert to the exact edit a chat-card undo
    // is unwinding, so a later edit of the same memory makes the undo refuse
    // rather than restore unrelated newer text. Absent for a plain revert.
    const body = await c.req.json().catch(() => null);
    const versionId = toObjectRecord(body)?.versionId;
    const result = await revertMemory(
      actor,
      requireRouteParam(c, "memoryId"),
      typeof versionId === "string" ? versionId : undefined,
    );
    if (!result.ok) throw writeError(result.code);
    return ApiResponse.success(c, { ok: true });
  });
}
