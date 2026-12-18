import { randomUUID } from "node:crypto";
import {
  currentPageRequestSchema,
  type CurrentPageCaptureUpload,
} from "@sourceweft/contracts";
import { toObjectRecord } from "../../shared/records";
import { ContentError } from "../content/errors";
import {
  deleteArtifactObjectsByPrefix,
  downloadArtifactObjectWithMetadata,
  listArtifactObjectKeysByPrefix,
  uploadArtifactObject,
} from "../sources/storage";
import { findActiveChatThreadRun } from "../threads/durable/repository";
import { resolveThreadTurnContext } from "../threads/turn/context";

/**
 * What the side panel read for a waiting `read_current_page` call (#793 PR 2),
 * kept only until the run that asked for it ends. The resume carries the
 * `captureId`, never the text, so page content stays out of the run's request
 * record and the paused checkpoint; the tool loads it after it resumes.
 *
 * Keys: `workspaces/{ws}/on-screen/{threadId}/{userId}/{toolCallId}/{captureId}`.
 */
export type CaptureOwner = {
  workspaceId: string;
  threadId: string;
  userId: string;
};

type CaptureScope = Omit<CaptureOwner, "userId"> & { userId?: string };

export const CAPTURE_CONTENT_TYPE = "application/json";
/** Three pages of at most 60,000 characters each, JSON-encoded, with room. */
export const CAPTURE_MAX_BYTES = 2 * 1024 * 1024;

const SEGMENT = /^[A-Za-z0-9_.:-]{1,200}$/;

function isSafeSegment(value: string): boolean {
  return SEGMENT.test(value) && value !== "." && value !== "..";
}

function segment(value: string, name: string): string {
  if (!isSafeSegment(value)) {
    throw new ContentError(400, "INVALID_CAPTURE", `Invalid ${name}`);
  }
  return value;
}

function scopePrefix(scope: CaptureScope): string {
  const thread = `workspaces/${segment(scope.workspaceId, "workspace")}/on-screen/${segment(scope.threadId, "thread")}/`;
  return scope.userId === undefined
    ? thread
    : `${thread}${segment(scope.userId, "user")}/`;
}

function callPrefix(owner: CaptureOwner, toolCallId: string): string {
  return `${scopePrefix(owner)}${segment(toolCallId, "tool call")}/`;
}

/** Stores one capture for one call, replacing what that call had before. */
export async function saveCapture(
  input: CaptureOwner & {
    toolCallId: string;
    body: Buffer;
    contentType: string;
  },
): Promise<{ captureId: string }> {
  const prefix = callPrefix(input, input.toolCallId);
  await deleteArtifactObjectsByPrefix({ prefix });
  const captureId = randomUUID();
  await uploadArtifactObject({
    key: `${prefix}${captureId}`,
    body: input.body,
    contentType: input.contentType,
  });
  return { captureId };
}

/**
 * Loads a capture the owner stored. With `toolCallId` it must belong to that
 * call; without it, the owner's own folder is searched. Anything else --
 * another person's, another chat's, an id that could leave its folder --
 * reads as absent.
 */
export async function loadCapture(
  input: CaptureOwner & {
    captureId: string;
    maxBytes: number;
    toolCallId?: string;
  },
): Promise<{ body: Buffer; contentType: string } | null> {
  if (
    !isSafeSegment(input.captureId) ||
    (input.toolCallId !== undefined && !isSafeSegment(input.toolCallId))
  ) {
    return null;
  }
  let key: string | undefined;
  if (input.toolCallId !== undefined) {
    key = `${callPrefix(input, input.toolCallId)}${input.captureId}`;
  } else {
    const owned = scopePrefix(input);
    const keys = await listArtifactObjectKeysByPrefix({ prefix: owned });
    key = keys.find((candidate) => {
      const rest = candidate.slice(owned.length).split("/");
      return rest.length === 2 && rest[1] === input.captureId;
    });
  }
  if (!key) return null;
  const object = await downloadArtifactObjectWithMetadata({
    key,
    maxBytes: input.maxBytes,
  });
  return object
    ? { body: Buffer.from(object.body), contentType: object.contentType }
    : null;
}

/** Deletes one person's captures in a chat, or the whole chat's. */
export async function deleteCaptures(scope: CaptureScope): Promise<void> {
  await deleteArtifactObjectsByPrefix({ prefix: scopePrefix(scope) });
}

/** Whether anything was uploaded for this chat (or one person in it). */
export async function hasCaptures(scope: CaptureScope): Promise<boolean> {
  const keys = await listArtifactObjectKeysByPrefix({
    prefix: scopePrefix(scope),
    maxKeys: 1,
  });
  return keys.length > 0;
}

/** Whether `toolCallId` is a page read the turn is parked on right now. */
function isWaitingPageRead(
  metadata: Record<string, unknown> | null,
  toolCallId: string,
): boolean {
  if (!metadata || metadata.isCancelled === true) return false;
  const toolCalls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : [];
  return toolCalls.some((value) => {
    const call = toObjectRecord(value);
    return (
      call?.id === toolCallId &&
      call.status === "approval_requested" &&
      currentPageRequestSchema.safeParse(call.output).success
    );
  });
}

/**
 * The upload endpoint's rules: only the chat's own person, only for a
 * `read_current_page` call the chat's last assistant message is waiting on,
 * and not while a run is going (the call is then no longer waiting).
 */
export async function uploadCaptureForWaitingCall(
  input: CaptureOwner & CurrentPageCaptureUpload,
): Promise<{ captureId: string }> {
  const { workspace, thread, latestAssistantMessage } =
    await resolveThreadTurnContext(input);
  if (thread.createdBy !== input.userId) {
    throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
  }
  const notWaiting = () =>
    new ContentError(
      409,
      "CURRENT_PAGE_NOT_WAITING",
      "This chat is not waiting for the page",
    );
  if (
    !latestAssistantMessage ||
    !isWaitingPageRead(
      toObjectRecord(latestAssistantMessage.metadata),
      input.toolCallId,
    )
  ) {
    throw notWaiting();
  }
  const active = await findActiveChatThreadRun({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
  });
  if (active) throw notWaiting();
  return saveCapture({
    workspaceId: workspace.id,
    threadId: thread.id,
    userId: input.userId,
    toolCallId: input.toolCallId,
    body: Buffer.from(JSON.stringify(input.pages)),
    contentType: CAPTURE_CONTENT_TYPE,
  });
}
