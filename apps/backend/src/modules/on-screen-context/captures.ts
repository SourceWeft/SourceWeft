import { randomUUID } from "node:crypto";
import {
  currentPageRequestSchema,
  type CurrentPageCaptureUpload,
} from "@sourceweft/contracts";
import { toObjectRecord } from "../../shared/records";
import { ContentError } from "../content/errors";
import {
  deleteArtifactObject,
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
 * Keys: `workspaces/{ws}/on-screen/{threadId}/{userId}/{toolCallId}/{captureId}`,
 * the tool call id base64url-encoded.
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

/**
 * The call's folder. A tool call id is the model provider's, so any
 * character may appear in it: it is encoded (base64url) rather than refused,
 * and the key stays one the server built.
 */
function callPrefix(owner: CaptureOwner, toolCallId: string): string {
  if (toolCallId.length < 1 || toolCallId.length > 200) {
    throw new ContentError(400, "INVALID_CAPTURE", "Invalid tool call");
  }
  return `${scopePrefix(owner)}${Buffer.from(toolCallId).toString("base64url")}/`;
}

/**
 * Stores one capture for one call, beside any it already has: the upload
 * endpoint keeps a call to one capture, and the read deletes them all.
 */
export async function saveCapture(
  input: CaptureOwner & {
    toolCallId: string;
    body: Buffer;
    contentType: string;
  },
): Promise<{ captureId: string }> {
  const prefix = callPrefix(input, input.toolCallId);
  const captureId = randomUUID();
  await uploadArtifactObject({
    key: `${prefix}${captureId}`,
    body: input.body,
    contentType: input.contentType,
  });
  return { captureId };
}

type CaptureRef = CaptureOwner & {
  toolCallId: string;
  captureId: string;
  maxBytes: number;
};

/**
 * Loads a capture the owner stored for this call. Anything else -- another
 * person's, another chat's, another call's, an id that could leave its
 * folder -- reads as absent.
 */
export async function loadCapture(
  input: CaptureRef,
): Promise<{ body: Buffer; contentType: string } | null> {
  if (!isSafeSegment(input.captureId)) return null;
  let key: string;
  try {
    key = `${callPrefix(input, input.toolCallId)}${input.captureId}`;
  } catch {
    return null;
  }
  const object = await downloadArtifactObjectWithMetadata({
    key,
    maxBytes: input.maxBytes,
  });
  return object
    ? { body: Buffer.from(object.body), contentType: object.contentType }
    : null;
}

/**
 * Loads a capture and deletes the call's captures: a capture is read once.
 * The same resume sent twice, or a retried run, then finds nothing. If the
 * delete fails the read fails too, rather than leave a second read possible.
 */
export async function takeCapture(
  input: CaptureRef,
): Promise<{ body: Buffer; contentType: string } | null> {
  const capture = await loadCapture(input);
  if (!capture) return null;
  await deleteArtifactObjectsByPrefix({
    prefix: callPrefix(input, input.toolCallId),
  });
  return capture;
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

/** How many captures the call has, counting up to two. */
async function callCaptureCount(
  owner: CaptureOwner,
  toolCallId: string,
): Promise<number> {
  const keys = await listArtifactObjectKeysByPrefix({
    prefix: callPrefix(owner, toolCallId),
    maxKeys: 2,
  });
  return keys.length;
}

/**
 * The upload endpoint's rules: only the chat's own person, only for a
 * `read_current_page` call the chat's last assistant message is waiting on,
 * not while a run is going (the call is then no longer waiting), and only
 * once per call: the first capture stays for the resume that carries its id,
 * so a second window of the same chat cannot replace it (409, as for a call
 * that is not waiting). Two uploads that race both give way.
 */
export async function uploadCaptureForWaitingCall(
  input: CaptureOwner & CurrentPageCaptureUpload,
): Promise<{ captureId: string }> {
  const notWaiting = () =>
    new ContentError(
      409,
      "CURRENT_PAGE_NOT_WAITING",
      "This chat is not waiting for the page",
    );
  const first = await waitingCallScope(input);
  if (!first) throw notWaiting();
  if ((await callCaptureCount(first, input.toolCallId)) > 0) {
    throw notWaiting();
  }
  const stored = await saveCapture({
    ...first,
    toolCallId: input.toolCallId,
    body: Buffer.from(JSON.stringify(input.pages)),
    contentType: CAPTURE_CONTENT_TYPE,
  });
  const own = `${callPrefix(first, input.toolCallId)}${stored.captureId}`;
  // Another upload for the call landed meanwhile: neither can tell which came
  // first, so this one is not kept (the other does the same).
  if ((await callCaptureCount(first, input.toolCallId)) > 1) {
    await deleteArtifactObject({ key: own });
    throw notWaiting();
  }
  // The turn may have ended (End, or its run finished and cleaned up) while
  // the page was being stored: then nothing will read or delete it, so it is
  // not kept.
  if (!(await waitingCallScope(input))) {
    await deleteArtifactObjectsByPrefix({
      prefix: callPrefix(first, input.toolCallId),
    });
    throw notWaiting();
  }
  return stored;
}

/**
 * Where the capture goes, if `toolCallId` is a page read this person's chat
 * is parked on right now; null if it is not waiting (or a run is going).
 * Not the chat's own person: 404, as for a chat they cannot see.
 */
async function waitingCallScope(
  input: CaptureOwner & { toolCallId: string },
): Promise<CaptureOwner | null> {
  const { workspace, thread, latestAssistantMessage } =
    await resolveThreadTurnContext(input);
  if (thread.createdBy !== input.userId) {
    throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
  }
  if (
    !latestAssistantMessage ||
    !isWaitingPageRead(
      toObjectRecord(latestAssistantMessage.metadata),
      input.toolCallId,
    )
  ) {
    return null;
  }
  const active = await findActiveChatThreadRun({
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
    threadId: thread.id,
  });
  if (active) return null;
  return {
    workspaceId: workspace.id,
    threadId: thread.id,
    userId: input.userId,
  };
}
