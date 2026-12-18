import { fileReferenceSchema, MAX_PINNED_THREADS } from "@sourceweft/contracts";
import { logger } from "../../shared/logger";
import { deleteCaptures } from "../on-screen-context/captures";
import { targetKey } from "../devices/access";
import { validateThreadExecutionTarget } from "../devices/service";
import type { ThreadExecutionTarget } from "@sourceweft/contracts";
import { findCitationByMessageRank } from "../citations";
import { sharingService } from "../sharing";
import { revokeShareLink } from "../sharing/store";
import { ContentError } from "../content/errors";
import type { MessageRecord, ThreadRecord } from "../content/types";
import { requireContentWorkspace } from "../workspace/guards";
import { workspaceService } from "../workspace";
import { canViewThread } from "../workspace/content-visibility";
import { normalizeContentTitle } from "../../shared/strings";
import { getMetadataNumber, getMetadataString } from "../sources/metadata";
import { cleanCitationExcerpt } from "./agent/citation-registry";
import { toObjectRecord } from "../../shared/records";
import {
  createThreadRecord,
  deleteThreadRecord,
  findThreadRecord,
  findRecentThreadRecordByUser,
  listChildThreadRecords,
  listThreadRecordsByWorkspace,
  setThreadArchivedRecord,
  setThreadMemoryEnabledRecord,
  renameThreadRecord,
  setThreadPinnedRecord,
  searchThreadRecords,
  updateThreadChatPreferencesRecord,
  updateThreadModelSettingsRecord,
  updateThreadVisibilityRecord,
} from "./thread/repository";
import { assertThreadManageable } from "./thread/host-owned";
import { buildSearchSnippet } from "./thread/search-snippet";
import {
  listMessageRecordPageByThread,
  findMessageRecord,
  listMessageRecordsByThread,
} from "./message-repository";
import {
  DEFAULT_THREAD_CHAT_PREFERENCES,
  normalizeThreadChatPreferences,
  type ThreadChatPreferencesPatch,
} from "./chat-preferences";
import {
  mergeThreadModelSettings,
  normalizeThreadModelSettings,
  pruneUnavailableThreadModelAliases,
  resolveThreadModelSettingsSnapshots,
  validateThreadModelSettings,
} from "./model-settings";
import { decodeThreadsCursor, encodeThreadsCursor } from "./thread/cursor";
import {
  createWorkspacePersona,
  deleteWorkspacePersona,
  listWorkspacePersonas,
  PERSONA_AVAILABLE_TOOLS,
  presentPersona,
  resolvePersona,
  updateWorkspacePersona,
  type PersonaOverrides,
} from "./agent";
import {
  listThreadModelCatalog,
  listThreadModelSelectorCatalog,
} from "./thread/model-catalog";
import { downloadChatImageObject } from "../sources/storage";
import { durableChatRunService } from "./durable/service";
import { threadBrowserGuardSignal } from "../browser/turn";
import { ACCOUNT_SUSPENDED_CODE } from "../user-suspension/store";
import { seedThreadSourceSelection } from "./source-selection-service";
import { findChatThreadRunByIdempotencyKey } from "./durable/repository";
import { RUN_IDEMPOTENCY_CONSTRAINT } from "./durable/run-constants";
import { isUniqueConstraintError } from "./durable/run-state";
import { streamThreadRoom } from "./durable/room-service";
import { readPresence } from "./durable/presence-store";
import { typingRateLimiter } from "./durable/typing-rate-limit";
import { notifyHub, publishThreadEvent } from "../../shared/notify-hub";
import { metrics } from "../../shared/metrics";
import {
  filterOrganizationMemberIds,
  findUserIdentitiesByIds,
} from "../workspace/store";
import type { ChatThreadRunMode, ChatThreadRunRecord } from "./durable/types";
import type { StreamThreadEventInput } from "./turn/types";
import { projectThreadMessageForClient } from "./message-client-view";
import type { ThreadChatPreferences } from "@sourceweft/contracts";

const DEFAULT_THREAD_PAGE_LIMIT = 20;

function decodeMessagesCursor(cursor: string | undefined) {
  if (!cursor) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as { createdAt?: unknown; id?: unknown };
    if (typeof parsed.id !== "string" || typeof parsed.createdAt !== "string") {
      return null;
    }

    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) {
      return null;
    }

    return { createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

function findImagePart(input: { contentJson: unknown; imageId: string }) {
  const contentJson =
    input.contentJson && typeof input.contentJson === "object"
      ? (input.contentJson as { parts?: unknown })
      : {};
  if (!Array.isArray(contentJson.parts)) {
    return null;
  }

  for (const part of contentJson.parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      continue;
    }
    const record = part as Record<string, unknown>;
    if (
      record.type === "image" &&
      record.id === input.imageId &&
      typeof record.storageKey === "string" &&
      typeof record.mimeType === "string" &&
      typeof record.fileName === "string"
    ) {
      return {
        fileName: record.fileName,
        mimeType: record.mimeType,
        storageBucket:
          typeof record.storageBucket === "string"
            ? record.storageBucket
            : null,
        storageKey: record.storageKey,
      };
    }
  }

  return null;
}

function sanitizeClientMessagePage(
  input: {
    items: MessageRecord[];
    nextCursor: string | null;
  },
  options?: { redactPrivateTools?: boolean },
) {
  return {
    ...input,
    items: input.items.map((message) =>
      projectThreadMessageForClient(message, options),
    ),
  };
}

export type StartThreadTurnInput = {
  localCaller?: import("../devices/access").LocalExecutionCaller;
  executionTarget?: ThreadExecutionTarget;
  workspaceId: string;
  userId: string;
  title?: string;
  modelSettings?: {
    llmProfileAlias?: string | null;
    imageProfileAlias?: string | null;
    visionProfileAlias?: string | null;
  };
  chatPreferences?: Partial<ThreadChatPreferences>;
  content: string;
  images?: StreamThreadEventInput["images"];
  webPages?: StreamThreadEventInput["webPages"];
  mentionedSourceIds?: string[];
  sourceIds?: string[];
  sourceSelectionRevision?: number;
  tools?: StreamThreadEventInput["tools"];
  command?: StreamThreadEventInput["command"];
  invocation?: StreamThreadEventInput["invocation"];
  timezone?: string;
  onScreen?: StreamThreadEventInput["onScreen"];
  idempotencyKey: string;
  llm?: StreamThreadEventInput["llm"];
  image?: StreamThreadEventInput["image"];
  vision?: StreamThreadEventInput["vision"];
  imageProfileAlias?: string | null;
  visionProfileAlias?: string | null;
};

/**
 * A turn the host starts for a person who is not there: a scheduled run.
 * `threadId` and `idempotencyKey` are derived by the caller from the thing
 * being run, so starting the same one again returns the same conversation and
 * the same run instead of a second one.
 */
export type StartScheduledTurnInput = {
  workspaceId: string;
  /** Whose identity the turn runs as, and who pays for it. */
  userId: string;
  threadId: string;
  idempotencyKey: string;
  title: string;
  content: string;
  /** Sources the conversation starts with; ones that are gone are left out. */
  sourceIds?: string[];
  tools?: StreamThreadEventInput["tools"];
  timezone?: string;
  llm?: StreamThreadEventInput["llm"];
  modelSettings?: StartThreadTurnInput["modelSettings"];
};

/**
 * Queue priority of a scheduled run's job. Jobs without a priority (a person
 * waiting on a reply) always run first.
 */
const SCHEDULED_TURN_JOB_PRIORITY = 10;

/** Search results returned when the caller does not ask for a limit. */
const DEFAULT_THREAD_SEARCH_LIMIT = 30;

/**
 * A run that failed before it reached the queue did nothing: no message, no
 * model call. Starting the same scheduled turn again gets a fresh run under
 * the next key of this many, in the same conversation.
 */
const SCHEDULED_TURN_START_KEYS = 5;
const CHAT_RUN_START_FAILED_CODE = "CHAT_RUN_START_FAILED";

/** What `getOrCreateRun` refuses with when the conversation already has an
 * active run, including one inserted between its lookup and its insert. */
const CHAT_RUN_ALREADY_ACTIVE_CODE = "CHAT_RUN_ALREADY_ACTIVE";

/** Largest serialized `hostContext` a host may attach to a run, in bytes. */
const HOST_CONTEXT_MAX_BYTES = 1024;

/**
 * A turn a host starts for a conversation it owns: a scheduled run, or a
 * workspace assistant's Router or ticket run. Same contract as
 * `StartScheduledTurnInput`, plus what differs between hosts.
 */
export type StartHostTurnInput = StartScheduledTurnInput & {
  origin: "scheduled" | "assistant_router" | "assistant_ticket";
  /** Visibility of a newly created conversation. Default private. */
  visibility?: "private" | "workspace";
  /** Queue priority of the run's job. Default the scheduled-run priority. */
  jobPriority?: number;
  /** Host-set credit ceiling for the run; see `StreamThreadEventInput.creditCap`. */
  creditCap?: number;
  /**
   * Host-set values handed to the origin provider with the turn (see
   * `agent/origin-providers.ts`). At most 1 KB serialized.
   */
  hostContext?: Record<string, string>;
  /**
   * The conversation already exists and is reused, possibly by a different
   * member than the one who created it (a Router conversation, created once by
   * its host). Nothing is created: the conversation must exist in this
   * workspace with this origin and be visible to `userId`, or the start is
   * refused with 404. Its title, visibility, model settings and source
   * selection are left as they are, so `sourceIds` may not be given.
   */
  existingThread?: boolean;
  /**
   * The turn starts with none of the conversation's earlier turns in its
   * model context: no base checkpoint and a graph thread of its own, keyed
   * by the run's idempotency key (a start retried under a `:retry-N` key gets
   * a new, empty one). The conversation's messages are still stored and
   * shown as usual. For a host whose every turn carries what it needs (a Router
   * batch); a conversation meant to remember stays without it.
   */
  freshContext?: boolean;
};

function assertHostContext(hostContext: StartHostTurnInput["hostContext"]) {
  if (hostContext === undefined) return;
  const valid =
    hostContext !== null &&
    typeof hostContext === "object" &&
    !Array.isArray(hostContext) &&
    Object.values(hostContext).every((value) => typeof value === "string");
  if (!valid) {
    throw new ContentError(
      400,
      "HOST_CONTEXT_INVALID",
      "Host context must map names to strings",
    );
  }
  if (
    Buffer.byteLength(JSON.stringify(hostContext), "utf8") >
    HOST_CONTEXT_MAX_BYTES
  ) {
    throw new ContentError(
      400,
      "HOST_CONTEXT_TOO_LARGE",
      `Host context is larger than ${HOST_CONTEXT_MAX_BYTES} bytes`,
    );
  }
}

/**
 * A run already recorded under a host turn's key, as that start's replay. It
 * must be the same person's run in the same conversation, or the start is
 * refused with 404. Null when the run never reached the queue: the caller
 * starts the turn again under its next key.
 */
async function hostTurnReplay(
  scope: { teamId: string; workspaceId: string },
  input: StartHostTurnInput,
  existingRun: ChatThreadRunRecord,
): Promise<{
  thread: ThreadRecord;
  run: ChatThreadRunRecord;
  created: false;
} | null> {
  const existingThread = await findThreadRecord({
    ...scope,
    threadId: existingRun.threadId,
  });
  if (
    existingRun.userId !== input.userId ||
    existingRun.threadId !== input.threadId ||
    !existingThread
  ) {
    throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
  }
  const neverStarted =
    existingRun.status === "failed" &&
    existingRun.errorCode === CHAT_RUN_START_FAILED_CODE;
  return neverStarted
    ? null
    : { thread: existingThread, run: existingRun, created: false };
}

/**
 * Starts a host-owned turn: an ordinary durable chat run, as `userId`, in a
 * conversation of the host's origin. The run goes through the same queue,
 * worker and turn pipeline as a turn a person sends; it is marked
 * `unattended`, so it binds read-class tools only, plus whatever the origin's
 * provider adds (see `agent/origin-providers.ts`).
 *
 * Safe to call again with the same ids, also at the same time (a kick and
 * the scheduler's tick starting one Router batch): a start whose run insert
 * loses to another start of the same key returns that run, `created: false`.
 * Thread creation and run creation are not one transaction: a crash in
 * between leaves an empty conversation that the next call picks up, and two
 * starts creating the same conversation share its one row (its id is the
 * caller's, inserted with `on conflict do nothing`).
 */
export async function startHostTurn(input: StartHostTurnInput): Promise<{
  thread: ThreadRecord;
  run: ChatThreadRunRecord;
  created: boolean;
}> {
  assertHostContext(input.hostContext);
  if (
    input.creditCap !== undefined &&
    !(Number.isFinite(input.creditCap) && input.creditCap >= 0)
  ) {
    throw new ContentError(
      400,
      "CREDIT_CAP_INVALID",
      "A run's credit cap must be a non-negative number",
    );
  }
  if (input.existingThread && (input.sourceIds?.length ?? 0) > 0) {
    throw new ContentError(
      400,
      "HOST_TURN_SOURCES_ON_EXISTING_THREAD",
      "Sources can only be selected when the conversation is created",
    );
  }
  const workspace = await requireContentWorkspace({
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  const scope = {
    teamId: workspace.organizationId,
    workspaceId: workspace.id,
  };

  let idempotencyKey: string | null = null;
  for (let attempt = 0; attempt < SCHEDULED_TURN_START_KEYS; attempt += 1) {
    const key =
      attempt === 0
        ? input.idempotencyKey
        : `${input.idempotencyKey}:retry-${attempt}`;
    const existingRun = await findChatThreadRunByIdempotencyKey({
      ...scope,
      idempotencyKey: key,
    });
    if (!existingRun) {
      idempotencyKey = key;
      break;
    }
    // A run that failed only because its user was suspended (#783) is not a real
    // prior result: once the user is restored, `getOrCreateRun` discards the
    // dead run and starts a genuinely fresh one under this same key. Reuse the
    // key (don't replay the terminal refusal, don't strand the dead run under a
    // burned retry key) and let `getOrCreateRun` do the discard — it still
    // checks ownership before discarding.
    if (
      existingRun.status === "failed" &&
      existingRun.errorCode === ACCOUNT_SUSPENDED_CODE
    ) {
      idempotencyKey = key;
      break;
    }
    const replay = await hostTurnReplay(scope, input, existingRun);
    if (replay) return replay;
  }
  if (!idempotencyKey) {
    throw new ContentError(
      503,
      input.origin === "scheduled"
        ? "SCHEDULED_TURN_START_FAILED"
        : "HOST_TURN_START_FAILED",
      input.origin === "scheduled"
        ? "The scheduled run could not be queued"
        : "The run could not be queued",
    );
  }

  let thread: ThreadRecord;
  if (input.existingThread) {
    const existing = await findThreadRecord({
      ...scope,
      threadId: input.threadId,
    });
    if (
      !existing ||
      existing.origin !== input.origin ||
      !canViewThread(input.userId, existing)
    ) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }
    thread = existing;
  } else {
    const modelSettings = await pruneUnavailableThreadModelAliases(
      normalizeThreadModelSettings(input.modelSettings),
    );
    await validateThreadModelSettings(modelSettings);
    thread = await createThreadRecord({
      id: input.threadId,
      ...scope,
      title: normalizeContentTitle(input.title, "New Thread"),
      createdBy: input.userId,
      modelSettings: await resolveThreadModelSettingsSnapshots(modelSettings),
      origin: input.origin,
      ...(input.visibility ? { visibility: input.visibility } : {}),
    });
    // A turn may only read sources its conversation has selected.
    await seedThreadSourceSelection({
      ...scope,
      threadId: thread.id,
      sourceIds: input.sourceIds ?? [],
    });
  }

  const request: StreamThreadEventInput = {
    workspaceId: input.workspaceId,
    threadId: thread.id,
    userId: input.userId,
    content: input.content,
    tools: input.tools,
    timezone: input.timezone,
    idempotencyKey,
    llm: input.llm,
    unattended: true,
    ...(input.creditCap !== undefined ? { creditCap: input.creditCap } : {}),
    ...(input.hostContext !== undefined
      ? { hostContext: { ...input.hostContext } }
      : {}),
    ...(input.freshContext
      ? {
          agentBaseCheckpoint: null,
          agentRunThreadId: `thread:${thread.id}:host:${idempotencyKey}`,
        }
      : {}),
  };
  try {
    const { run, created } = await durableChatRunService.getOrCreateRun({
      workspaceId: input.workspaceId,
      threadId: thread.id,
      userId: input.userId,
      idempotencyKey,
      mode: "send",
      request,
      jobPriority: input.jobPriority ?? SCHEDULED_TURN_JOB_PRIORITY,
    });
    return { thread, run, created };
  } catch (error) {
    // Another start of this same turn inserted its run after this one looked
    // for it. Its insert surfaces here as the conversation's one-active-run
    // conflict (a 409) or, in principle, the key's own unique index. Only a
    // run actually recorded under this key makes it a replay; anything else
    // (another key's run, any other failure) is thrown as it was.
    const raced =
      isUniqueConstraintError(error, RUN_IDEMPOTENCY_CONSTRAINT) ||
      (error instanceof ContentError &&
        error.code === CHAT_RUN_ALREADY_ACTIVE_CODE);
    if (!raced) throw error;
    const winner = await findChatThreadRunByIdempotencyKey({
      ...scope,
      idempotencyKey,
    });
    const replay = winner ? await hostTurnReplay(scope, input, winner) : null;
    if (!replay) throw error;
    return replay;
  }
}

/**
 * Refuses managing (delete, archive, visibility) a host-owned conversation
 * the caller can see; one they cannot see is left to the caller's own
 * "not found", so the refusal never reveals a conversation.
 */
async function refuseHostOwnedManagement(input: {
  teamId: string;
  workspaceId: string;
  threadId: string;
  userId: string;
}) {
  const thread = await findThreadRecord({
    threadId: input.threadId,
    teamId: input.teamId,
    workspaceId: input.workspaceId,
  });
  if (thread && canViewThread(input.userId, thread)) {
    assertThreadManageable(thread);
  }
}

class ContentThreadService {
  async listThreads(input: {
    workspaceId: string;
    userId: string;
    limit?: number;
    cursor?: string;
    archived?: boolean;
    /** The viewer's pinned chats (one page, no cursor). */
    pinned?: boolean;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const limit =
      input.limit ??
      (input.pinned ? MAX_PINNED_THREADS : DEFAULT_THREAD_PAGE_LIMIT);
    const decodedCursor = input.cursor
      ? decodeThreadsCursor(input.cursor)
      : undefined;

    const items = await listThreadRecordsByWorkspace({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      limit: limit + 1,
      cursor: decodedCursor,
      archived: input.archived ?? false,
      pinned: input.pinned ?? false,
    });

    const pageItems = items.slice(0, limit);
    const hasMore = !input.pinned && items.length > limit;
    const lastVisible = pageItems[pageItems.length - 1] ?? null;
    const nextCursor =
      hasMore && lastVisible
        ? encodeThreadsCursor({
            id: lastVisible.id,
            // Must mirror the list's sort key (coalesce(last_message_at,
            // created_at)) so the keyset picks up exactly where this page ended.
            activityAt: lastVisible.lastMessageAt ?? lastVisible.createdAt,
          })
        : null;

    // One visible level of nesting: attach each page item's sub-agent
    // conversations so the sidebar never has to page for them separately.
    const children = await listChildThreadRecords({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      parentThreadIds: pageItems.map((thread) => thread.id),
    });
    const childrenByParent = new Map<string, typeof children>();
    for (const child of children) {
      if (!child.parentThreadId) {
        continue;
      }
      const bucket = childrenByParent.get(child.parentThreadId) ?? [];
      bucket.push(child);
      childrenByParent.set(child.parentThreadId, bucket);
    }

    return {
      items: pageItems.map((thread) => ({
        ...thread,
        children: childrenByParent.get(thread.id) ?? [],
      })),
      nextCursor,
    };
  }

  async listChildThreads(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const parent = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });
    if (!parent || !canViewThread(input.userId, parent)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    const items = await listChildThreadRecords({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      parentThreadIds: [parent.id],
    });

    return { items };
  }

  async listPersonas(input: { workspaceId: string; userId: string }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const items = await listWorkspacePersonas({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    return {
      items: items.map(presentPersona),
      availableTools: [...PERSONA_AVAILABLE_TOOLS],
    };
  }

  async createPersona(input: {
    workspaceId: string;
    userId: string;
    /** A built-in slug or a workspace persona id to clone. */
    sourceId: string;
    overrides?: PersonaOverrides;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const persona = await createWorkspacePersona({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      sourceId: input.sourceId,
      overrides: input.overrides,
    });

    return { persona: presentPersona(persona) };
  }

  async updatePersona(input: {
    workspaceId: string;
    userId: string;
    personaId: string;
    patch: PersonaOverrides;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    await requirePersonaAuthorship({
      workspace,
      workspaceId: input.workspaceId,
      userId: input.userId,
      personaId: input.personaId,
    });

    const persona = await updateWorkspacePersona({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      personaId: input.personaId,
      patch: input.patch,
    });
    if (!persona) {
      throw new ContentError(404, "PERSONA_NOT_FOUND", "Persona not found");
    }

    return { persona: presentPersona(persona) };
  }

  async deletePersona(input: {
    workspaceId: string;
    userId: string;
    personaId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    await requirePersonaAuthorship({
      workspace,
      workspaceId: input.workspaceId,
      userId: input.userId,
      personaId: input.personaId,
    });

    const deleted = await deleteWorkspacePersona({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      personaId: input.personaId,
    });
    if (!deleted) {
      throw new ContentError(404, "PERSONA_NOT_FOUND", "Persona not found");
    }

    return { deleted: true as const, personaId: input.personaId };
  }

  async getThread(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    return { thread };
  }

  async deleteThread(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    await refuseHostOwnedManagement({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
      userId: input.userId,
    });

    // A plain editor may delete only their own threads; a content admin may
    // delete any thread visible to them. Resolve the caller's content-plane
    // standing to decide which.
    const access = await workspaceService.resolveAccess({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const isContentAdmin = access
      ? workspaceService.canAdministerContent(access)
      : false;

    const deleted = await deleteThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      isContentAdmin,
    });

    if (!deleted) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    // The snapshot row goes with the thread (FK cascade); the link itself is
    // revoked so the token stops resolving rather than dangling.
    await revokeShareLink({ targetType: "thread", targetId: input.threadId });
    // Pages uploaded for a page read that never resumed go with the chat.
    await deleteCaptures({
      workspaceId: workspace.id,
      threadId: input.threadId,
    }).catch((error) => {
      logger.warn("Failed to delete page captures with the chat", {
        threadId: input.threadId,
        error: error instanceof Error ? error.message : String(error),
      });
    });

    return {
      deleted: true as const,
      threadId: input.threadId,
    };
  }

  async setThreadArchived(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    archived: boolean;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    await refuseHostOwnedManagement({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
      userId: input.userId,
    });

    // Archiving hides the chat from everyone who can see it, so it takes the
    // same standing as deleting it.
    const access = await workspaceService.resolveAccess({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const isContentAdmin = access
      ? workspaceService.canAdministerContent(access)
      : false;

    const updated = await setThreadArchivedRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      isContentAdmin,
      archived: input.archived,
    });

    if (!updated) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    return { threadId: input.threadId, archived: input.archived };
  }

  /** Renames a top-level chat under the same rule as archive and delete. */
  async renameThread(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    title: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const access = await workspaceService.resolveAccess({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const isContentAdmin = access
      ? workspaceService.canAdministerContent(access)
      : false;
    const title = input.title.trim();

    const updated = await renameThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      isContentAdmin,
      title,
    });
    if (!updated) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    return { threadId: input.threadId, title };
  }

  /** Pins or unpins a chat for this member only. */
  async setThreadPinned(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    pinned: boolean;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const outcome = await setThreadPinnedRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      pinned: input.pinned,
    });
    if (outcome === "not_found") {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }
    if (outcome === "limit") {
      throw new ContentError(
        409,
        "PIN_LIMIT_REACHED",
        `At most ${MAX_PINNED_THREADS} chats can be pinned`,
      );
    }

    return { threadId: input.threadId, pinned: input.pinned };
  }

  /**
   * Turns long-term memory on or off for one chat. Only its creator may, so
   * somebody who can merely see the chat cannot decide what it remembers.
   */
  async setThreadMemoryEnabled(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    enabled: boolean;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const scope = {
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    };

    const thread = await findThreadRecord(scope);
    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }
    if (thread.createdBy !== input.userId) {
      throw new ContentError(
        403,
        "THREAD_MEMORY_FORBIDDEN",
        "Only the chat's creator can change its memory setting",
      );
    }

    const updated = await setThreadMemoryEnabledRecord({
      ...scope,
      creatorUserId: input.userId,
      enabled: input.enabled,
    });
    if (!updated) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    return { threadId: input.threadId, enabled: input.enabled };
  }

  /**
   * Chats the member can see whose title or user/assistant message text
   * contains `q`, archived ones included and flagged.
   */
  async searchThreads(input: {
    workspaceId: string;
    userId: string;
    q: string;
    limit?: number;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const query = input.q.trim();

    const rows = await searchThreadRecords({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      query,
      limit: input.limit ?? DEFAULT_THREAD_SEARCH_LIMIT,
    });

    return {
      items: rows.map((row) => ({
        thread: row.thread,
        archived: row.archived,
        match:
          row.titleMatch || row.hitContent === null
            ? { kind: "title" as const, snippet: row.thread.title }
            : {
                kind: "message" as const,
                snippet: buildSearchSnippet(row.hitContent, query),
              },
      })),
    };
  }

  async updateThreadModelSettings(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    llmProfileAlias?: string | null;
    imageProfileAlias?: string | null;
    visionProfileAlias?: string | null;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    const patch = {
      llmProfileAlias: input.llmProfileAlias,
      imageProfileAlias: input.imageProfileAlias,
      visionProfileAlias: input.visionProfileAlias,
    };
    if (
      patch.llmProfileAlias === undefined &&
      patch.imageProfileAlias === undefined &&
      patch.visionProfileAlias === undefined
    ) {
      throw new ContentError(
        400,
        "MODEL_SETTINGS_EMPTY_PATCH",
        "At least one model alias must be provided",
      );
    }

    const currentSettings = normalizeThreadModelSettings(thread.modelSettings);
    const sanitizedCurrentSettings =
      await pruneUnavailableThreadModelAliases(currentSettings);

    const nextSettings = await pruneUnavailableThreadModelAliases(
      mergeThreadModelSettings(sanitizedCurrentSettings, patch),
    );

    await validateThreadModelSettings(nextSettings);
    const resolvedNextSettings =
      await resolveThreadModelSettingsSnapshots(nextSettings);

    const updated = await updateThreadModelSettingsRecord({
      threadId: thread.id,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      modelSettings: resolvedNextSettings,
    });

    if (!updated) {
      throw new ContentError(
        500,
        "THREAD_UPDATE_FAILED",
        "Failed to update thread settings",
      );
    }

    return { thread: updated };
  }

  async updateThreadChatPreferences(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    chatPreferences: ThreadChatPreferencesPatch;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    const updated = await updateThreadChatPreferencesRecord({
      threadId: thread.id,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      chatPreferences: input.chatPreferences,
    });

    if (!updated) {
      throw new ContentError(
        500,
        "THREAD_UPDATE_FAILED",
        "Failed to update thread chat preferences",
      );
    }

    return { thread: updated };
  }

  async updateThreadVisibility(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    visibility: "private" | "workspace";
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    await refuseHostOwnedManagement({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
      userId: input.userId,
    });

    // Scoped to the author in the repository. A thread the caller can see but
    // did not create returns null here, and that is intentional: reading a
    // shared thread does not grant the right to change who else can read it.
    const updated = await updateThreadVisibilityRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      visibility: input.visibility,
    });

    if (!updated) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    // Sub-second eviction: any live room subscriber re-checks canViewThread and
    // ends its stream if it no longer qualifies (e.g. flipped to private). The
    // per-beat re-auth is the backstop if this NOTIFY is missed.
    void publishThreadEvent({
      threadId: input.threadId,
      workspaceId: workspace.id,
      kind: "access_changed",
    }).catch(() => undefined);

    // Revocation and inherited artifact visibility already committed with the
    // thread. Audit only those committed revocations, after releasing its lock.
    await sharingService.recordSharesRevokedForPrivatedThread({
      teamId: workspace.organizationId,
      actorUserId: input.userId,
      artifactIds: updated.revokedArtifactIds,
    });

    return { thread: updated.thread };
  }

  async getInitialChatPreferences(input: {
    workspaceId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const recentThread = await findRecentThreadRecordByUser({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
    });

    if (!recentThread) {
      return { initialChatPreferences: DEFAULT_THREAD_CHAT_PREFERENCES };
    }
    // A skill selection belongs to the conversation it was made in; a new
    // chat starts from the defaults rather than the last thread's checks.
    const { skillIds: _skillIds, ...initialChatPreferences } =
      normalizeThreadChatPreferences(recentThread.chatPreferences);
    return { initialChatPreferences };
  }

  async listThreadModelCatalog(input: { workspaceId: string; userId: string }) {
    return listThreadModelCatalog(input);
  }

  async listThreadModelSelectorCatalog(input: {
    workspaceId: string;
    userId: string;
  }) {
    return listThreadModelSelectorCatalog(input);
  }

  async createThread(input: {
    creationId?: string;
    executionTarget?: ThreadExecutionTarget;
    workspaceId: string;
    userId: string;
    title?: string;
    modelSettings?: {
      llmProfileAlias?: string | null;
      imageProfileAlias?: string | null;
      visionProfileAlias?: string | null;
    };
    chatPreferences?: Partial<ThreadChatPreferences>;
    /** Nest the new thread one level under an existing, visible thread. */
    parentThreadId?: string | null;
    /** The persona that owns the thread: a built-in slug or a workspace persona id. */
    personaId?: string | null;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    if (input.creationId) {
      const existing = await findThreadRecord({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: input.creationId,
      });
      if (existing) {
        if (
          existing.createdBy !== input.userId ||
          targetKey(existing.executionTarget ?? { kind: "cloud" }) !==
            targetKey(input.executionTarget ?? { kind: "cloud" })
        )
          throw new ContentError(
            409,
            "CREATION_CONTEXT_REUSED",
            "This creation context has already been used for another conversation.",
          );
        return { thread: existing };
      }
    }
    await validateThreadExecutionTarget(input.userId, input.executionTarget);
    const persona = input.personaId
      ? await resolvePersona({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
          personaId: input.personaId,
        })
      : null;
    if (input.personaId && !persona) {
      throw new ContentError(404, "PERSONA_NOT_FOUND", "Persona not found");
    }

    const parent = input.parentThreadId
      ? await findThreadRecord({
          threadId: input.parentThreadId,
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
        })
      : null;
    if (
      input.parentThreadId &&
      (!parent || !canViewThread(input.userId, parent))
    ) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }
    if (parent?.parentThreadId) {
      // One visible level: a sub-agent conversation cannot host its own.
      throw new ContentError(
        400,
        "THREAD_NESTING_TOO_DEEP",
        "A sub-agent conversation cannot be nested under another one",
      );
    }

    // The persona's preferred model seeds the thread's settings so the normal
    // per-thread resolution applies unchanged; an explicit request still wins.
    const modelSettings = await pruneUnavailableThreadModelAliases(
      normalizeThreadModelSettings({
        ...(persona?.modelSettings ?? {}),
        ...(input.modelSettings ?? {}),
      }),
    );
    await validateThreadModelSettings(modelSettings);
    const resolvedModelSettings =
      await resolveThreadModelSettingsSnapshots(modelSettings);

    const thread = await createThreadRecord({
      id: input.creationId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      title: normalizeContentTitle(input.title, persona?.name ?? "New Thread"),
      createdBy: input.userId,
      modelSettings: resolvedModelSettings,
      chatPreferences: input.chatPreferences,
      // A child starts with its parent's audience (a public link is a grant on
      // the parent alone, so it does not carry over); it can be changed later.
      ...(parent
        ? {
            visibility:
              parent.visibility === "private" ? "private" : "workspace",
          }
        : {}),
      parentThreadId: parent?.id ?? null,
      personaId: persona?.slug ?? null,
      origin: "user",
      executionTarget: input.executionTarget,
    });

    return { thread };
  }

  async startThreadTurn(input: StartThreadTurnInput) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const existingRun = await findChatThreadRunByIdempotencyKey({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      idempotencyKey: input.idempotencyKey,
    });
    if (existingRun) {
      if (existingRun.userId !== input.userId) {
        throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
      }
      const existingThread = await findThreadRecord({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: existingRun.threadId,
      });
      if (!existingThread || !canViewThread(input.userId, existingThread)) {
        throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
      }
      const previous = existingThread.executionTarget ?? { kind: "cloud" };
      const requested = input.executionTarget ?? { kind: "cloud" };
      if (
        previous.kind !== requested.kind ||
        (previous.kind === "local" &&
          requested.kind === "local" &&
          (previous.deviceId !== requested.deviceId ||
            previous.directoryGrantId !== requested.directoryGrantId))
      ) {
        throw new ContentError(
          409,
          "EXECUTION_TARGET_IMMUTABLE",
          "A conversation execution environment cannot be changed. Create a new conversation.",
        );
      }
      return { thread: existingThread, run: existingRun };
    }

    await validateThreadExecutionTarget(input.userId, input.executionTarget);
    const modelSettings = await pruneUnavailableThreadModelAliases(
      normalizeThreadModelSettings(input.modelSettings),
    );
    await validateThreadModelSettings(modelSettings);
    const resolvedModelSettings =
      await resolveThreadModelSettingsSnapshots(modelSettings);

    const thread = await createThreadRecord({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      title: normalizeContentTitle(input.title, "New Thread"),
      createdBy: input.userId,
      modelSettings: resolvedModelSettings,
      chatPreferences: input.chatPreferences,
      executionTarget: input.executionTarget,
    });

    const mode: ChatThreadRunMode = "send";
    if (thread.executionTarget?.kind === "local") {
      const { requireLocalConversationReady } =
        await import("../devices/availability");
      await requireLocalConversationReady({ ...input, threadId: thread.id });
    }
    const request: StreamThreadEventInput = {
      localCaller: input.localCaller,
      workspaceId: input.workspaceId,
      threadId: thread.id,
      userId: input.userId,
      content: input.content,
      images: input.images,
      webPages: input.webPages,
      mentionedSourceIds: input.mentionedSourceIds,
      sourceIds: input.sourceIds,
      sourceSelectionRevision: input.sourceSelectionRevision,
      tools: input.tools,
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
    };

    const { run } = await durableChatRunService.getOrCreateRun({
      workspaceId: input.workspaceId,
      threadId: thread.id,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      mode,
      request,
    });

    return { thread, run };
  }

  /**
   * Starts a scheduled run: a new conversation with origin `scheduled` and an
   * ordinary durable chat run in it, as `userId`. The run goes through the
   * same queue, worker and turn pipeline as a turn a person sends; the only
   * differences are the conversation's origin, the lower queue priority and
   * the `unattended` mark that makes the turn bind read-class tools only.
   * See `startHostTurn`.
   */
  async startScheduledTurn(input: StartScheduledTurnInput) {
    return startHostTurn({ ...input, origin: "scheduled" });
  }

  async getCitationDetail(input: {
    workspaceId: string;
    messageId: string;
    rank: number;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const citation = await findCitationByMessageRank({
      userId: input.userId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      messageId: input.messageId,
      rank: input.rank,
    });

    if (!citation) {
      throw new ContentError(404, "CITATION_NOT_FOUND", "Citation not found");
    }

    const thread = await findThreadRecord({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: citation.threadId,
    });
    if (!thread || !canViewThread(input.userId, thread))
      throw new ContentError(404, "CITATION_NOT_FOUND", "Citation not found");
    const snapshot = toObjectRecord(citation.metadataJson);
    if (!snapshot)
      throw new ContentError(
        500,
        "CITATION_INVALID",
        "Citation metadata is invalid.",
      );
    const fileReference =
      snapshot.fileReference === undefined
        ? undefined
        : fileReferenceSchema.parse(snapshot.fileReference);
    const sourceTitleSnapshot = getMetadataString(snapshot, "sourceTitle");
    const chunkNoSnapshot = getMetadataNumber(snapshot, "chunkNo");
    const excerptSnapshot = getMetadataString(snapshot, "excerpt");
    const contentSnapshot = getMetadataString(snapshot, "content");
    const supportSnapshot = getMetadataString(snapshot, "support");
    const support =
      supportSnapshot === "strong" || supportSnapshot === "weak"
        ? supportSnapshot
        : undefined;
    const hasSpan = citation.startChar !== null && citation.endChar !== null;

    return {
      citation: {
        citation: citation.citationKey,
        fileReference,
        score: citation.score,
        sourceId: citation.sourceId,
        sourceTitle: citation.sourceTitle ?? sourceTitleSnapshot,
        documentId: citation.documentId,
        chunkId:
          citation.chunkId ??
          getMetadataString(snapshot, "referenceKey") ??
          citation.externalUri ??
          `external:${citation.citationKey}`,
        chunkNo: chunkNoSnapshot,
        externalUri: citation.externalUri,
        // An anchored quote is the raw passage, markup included.
        excerpt: hasSpan
          ? cleanCitationExcerpt(citation.quoteText ?? "")
          : (citation.quoteText ??
            citation.chunkContent ??
            excerptSnapshot ??
            ""),
        content: contentSnapshot,
        ...(support ? { support } : {}),
        ...(hasSpan
          ? {
              startChar: citation.startChar!,
              endChar: citation.endChar!,
              spanText: citation.quoteText ?? undefined,
            }
          : {}),
      },
    };
  }

  async listThreadMessages(input: {
    cursor?: string;
    after?: string;
    include?: string;
    limit?: number;
    workspaceId: string;
    threadId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }
    const includeFields = new Set(
      (input.include ?? "metadata,contentJson,citations")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    );
    const include = {
      citations: includeFields.has("citations"),
      contentJson: includeFields.has("contentJson"),
      metadata: includeFields.has("metadata"),
    };
    // Only the thread's creator may read private tool calls (memory, and
    // `chat_search` / `chat_read`); a thread shared to the workspace keeps the
    // creator's memory and other-chat text from every other viewer.
    const pageOptions = {
      redactPrivateTools: thread.createdBy !== input.userId,
    };

    // Pagination-independent signal every viewer gets: whether this chat has
    // been near a browser (same rule as the outward gate, resolved through the
    // root chat for a sub-agent child chat). The chat view gates remote markdown
    // images on it so a page-steered image can't auto-load even when the browser
    // tool calls sit in an unloaded older window (Issue #810, I3). Just a
    // boolean, so a non-creator of a widened chat learns nothing else.
    const threadUsedBrowser = await threadBrowserGuardSignal({
      id: thread.id,
      parentThreadId: thread.parentThreadId,
    });

    if (input.limit) {
      const page = await listMessageRecordPageByThread({
        include,
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: thread.id,
        before: decodeMessagesCursor(input.cursor),
        after: decodeMessagesCursor(input.after),
        limit: input.limit,
      });

      return { ...sanitizeClientMessagePage(page, pageOptions), threadUsedBrowser };
    }

    const items = await listMessageRecordsByThread({
      include,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: thread.id,
    });

    return {
      ...sanitizeClientMessagePage({ items, nextCursor: null }, pageOptions),
      threadUsedBrowser,
    };
  }

  /**
   * Authorize and open a live thread room (SSE). Authorization is identical to
   * `listThreadMessages` — a workspace member who can see the thread — and is
   * performed up front so a non-viewer gets a clean 404, never a half-open
   * event-stream. The returned generator subscribes to the NotifyHub and yields
   * thin wake-up frames; the client reconciles content over REST.
   */
  async openThreadRoom(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    signal?: AbortSignal;
  }): Promise<AsyncGenerator<string>> {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    // Admission AFTER the access gate, so an unauthorized viewer always gets 404
    // (never a 503 capacity oracle for a thread they can't see). At capacity the
    // client falls back to low-frequency polling.
    const reserved = notifyHub.reserve(thread.id);
    if (!reserved.ok) {
      throw new ContentError(
        503,
        "THREAD_ROOM_AT_CAPACITY",
        "This thread's live room is at capacity",
      );
    }

    return streamThreadRoom({
      threadId: thread.id,
      workspaceId: workspace.id,
      viewerUserId: input.userId,
      reservation: reserved.reservation,
      signal: input.signal,
      // Re-run the FULL open gate each beat so a viewer who loses access
      // mid-stream (removed from the workspace, or the thread flipped to
      // private) is evicted within one beat — not just a thread-visibility
      // recheck, which would miss a workspace-membership removal.
      checkAccess: async () => {
        const currentWorkspace = await workspaceService.resolveWorkspace({
          workspaceId: input.workspaceId,
          userId: input.userId,
        });
        if (!currentWorkspace) {
          return false;
        }
        const currentThread = await findThreadRecord({
          threadId: input.threadId,
          teamId: currentWorkspace.organizationId,
          workspaceId: currentWorkspace.id,
        });
        return Boolean(
          currentThread && canViewThread(input.userId, currentThread),
        );
      },
    });
  }

  /**
   * Broadcast that a viewer is typing. Same `canViewThread` gate as the room,
   * server-side rate limited, fire-and-forget. `threadId`/`userId` come from the
   * route + session, never the body, so typing can't be forged as another user.
   */
  async emitTyping(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    typing: boolean;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    if (!typingRateLimiter.allow(input.userId, thread.id)) {
      metrics.inc("typing.dropped");
      return;
    }

    metrics.inc("typing.broadcasts");
    void publishThreadEvent({
      threadId: thread.id,
      workspaceId: workspace.id,
      kind: "typing",
      actorUserId: input.userId,
      typing: input.typing,
    }).catch(() => undefined);
  }

  /**
   * Resolve display identities for viewers currently present on a thread. Gated
   * by `canViewThread`, and the requested ids are intersected with the LIVE
   * presence roster so this can't be used to scrape arbitrary users. Covers
   * guests (cross-org users not in the member table) — flagged `isGuest`.
   * Display-only (name/image): email never crosses the presence surface —
   * member emails belong to the member-management screens, and a guest viewer
   * must not learn members' emails (nor members a guest's) just by co-viewing.
   */
  async resolveThreadPresenceIdentities(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    userIds: string[];
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const thread = await findThreadRecord({
      threadId: input.threadId,
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });

    if (!thread || !canViewThread(input.userId, thread)) {
      throw new ContentError(404, "THREAD_NOT_FOUND", "Thread not found");
    }

    const present = new Set(await readPresence(thread.id));
    const wanted = [...new Set(input.userIds)].filter((id) => present.has(id));
    if (wanted.length === 0) {
      return { identities: [] };
    }

    const [records, memberIds] = await Promise.all([
      findUserIdentitiesByIds(wanted),
      filterOrganizationMemberIds({
        organizationId: workspace.organizationId,
        userIds: wanted,
      }),
    ]);

    return {
      identities: records.map((record) => ({
        userId: record.userId,
        name: record.name,
        image: record.image,
        isGuest: !memberIds.has(record.userId),
      })),
    };
  }

  async getMessageImageFile(input: {
    workspaceId: string;
    messageId: string;
    imageId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });

    const message = await findMessageRecord({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      messageId: input.messageId,
    });
    if (!message) {
      throw new ContentError(404, "MESSAGE_NOT_FOUND", "Message not found");
    }

    const image = findImagePart({
      contentJson: message.contentJson,
      imageId: input.imageId,
    });
    if (!image) {
      throw new ContentError(
        404,
        "CHAT_IMAGE_NOT_FOUND",
        "Message image not found",
      );
    }

    return {
      body: await downloadChatImageObject({
        bucket: image.storageBucket,
        key: image.storageKey,
      }),
      contentType: image.mimeType,
      fileName: image.fileName,
    };
  }
}

/**
 * Who may change or remove a workspace persona: its creator, or a workspace
 * admin (the same content-plane standing `deleteThread` consults). Built-ins
 * are code and have no author, so they are refused outright — clone instead.
 */
async function requirePersonaAuthorship(input: {
  workspace: { id: string; organizationId: string };
  workspaceId: string;
  userId: string;
  personaId: string;
}) {
  const existing = await resolvePersona({
    teamId: input.workspace.organizationId,
    workspaceId: input.workspace.id,
    personaId: input.personaId,
  });
  if (!existing) {
    throw new ContentError(404, "PERSONA_NOT_FOUND", "Persona not found");
  }
  if (existing.trust === "system") {
    throw new ContentError(
      400,
      "PERSONA_READ_ONLY",
      "Built-in agents cannot be changed; start a copy instead",
    );
  }
  if (existing.createdBy === input.userId) {
    return existing;
  }
  const access = await workspaceService.resolveAccess({
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  if (!access || !workspaceService.canAdministerContent(access)) {
    throw new ContentError(
      403,
      "PERSONA_FORBIDDEN",
      "Only the agent's creator or a workspace admin can change it",
    );
  }
  return existing;
}

export const contentThreadService = new ContentThreadService();
