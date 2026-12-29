import { ContentError } from "../../content/errors";
import {
  isModelUpstreamContentErrorCode,
  sanitizeClientErrorMessage,
} from "../../content/model-gateway-error";
import type { ThreadRunFailureSummary } from "@sourceweft/contracts/threads";
import { requireContentWorkspace } from "../../workspace/guards";
import {
  enqueueThreadChatRunJob,
  parseThreadChatRunJobId,
  type ThreadChatRunJobPayload,
  type ThreadChatRunJobResult,
} from "../../content/queue";
import type {
  EditThreadInput,
  RefreshThreadInput,
  ResumeThreadInput,
} from "../stream/types";
import type { StreamThreadEventInput } from "../turn/types";
import {
  createChatThreadRun,
  discardFailedChatThreadRun,
  findActiveChatThreadRun,
  findLatestChatThreadRunSummary,
  findChatThreadRunById,
  findChatThreadRunStopState,
  findChatThreadRunByIdempotencyKey,
  listExpiredApprovalWaitingRuns,
  listSilentActiveRuns,
  finishChatThreadRun,
  isActiveChatRunStatus,
  markChatThreadRunQueued,
  markChatThreadRunRunning,
  requestChatThreadRunCancel,
  touchChatThreadRunHeartbeat,
  updateChatThreadRunProgress,
} from "./repository";
import { chatRunStreamManager } from "./stream-manager";
import { redactPrivateToolsFromSsePayload } from "../private-tool-redaction";
import { findThreadRecord } from "../thread/repository";
import { assertTurnAllowedInThread } from "../thread/host-owned";
import { SOURCEWEFT_WEB_RUN_STOP_SUFFIX } from "./constants";
import type {
  ChatRunSnapshot,
  ChatThreadRunMode,
  ChatThreadRunRecord,
  DurableRunRequestSnapshot,
} from "./types";
import { logger } from "../../../shared/logger";
import { withoutUnusablePageTitle } from "../../on-screen-context/eligibility";
import {
  ACCOUNT_SUSPENDED_CODE,
  isUserSuspended,
} from "../../user-suspension/store";
import { logChatRunStarted } from "./run-activity-log";
import {
  ACTIVE_RUN_CONSTRAINT,
  ATTACH_HEARTBEAT_MS,
  ATTACH_POLL_MS,
  CLIENT_CANCELLED_CODE,
  CLIENT_CANCELLED_MESSAGE,
  COMPLETE_RESULT_WAIT_TIMEOUT_MS,
  EXPIRED_APPROVAL_SWEEP_LIMIT,
  ORPHANED_QUEUED_RUN_GRACE_MS,
  STALE_ACTIVE_RUN_SWEEP_LIMIT,
  STOP_RESULT_WAIT_TIMEOUT_MS,
} from "./run-constants";
import {
  isStaleActiveRun,
  isTerminalRunStatus,
  isUniqueConstraintError,
  parseSsePayload,
  shouldCompleteApprovalRunWithoutPendingConfirmations,
  toTerminalJobStatus,
  toRunStopError,
} from "./run-state";
import {
  buildStoppedRunFallback,
  findViewableRun,
  getRunResult,
  isRunThreadViewable,
  resolveAttachRunState,
  resolveOwnedRun,
  resolveViewableRun,
  toStoppedThreadRun,
  wait,
  waitForRunResult,
} from "./run-results";
import {
  cancelProposedConfirmationActions,
  cancelRunBeforeMessages,
  completeApprovalRunIfNoPendingConfirmations,
  expireApprovalWaitingRun,
  failRunBeforeMessages,
  failRunIfStale,
  failStaleActiveRunWithDependencies,
  finishRunIfSnapshotIsTerminal,
  finishRunIfSnapshotIsTerminalWithDependencies,
  forceCancelStoppedRun,
  releaseSandboxLeaseForTerminalRun,
} from "./run-recovery";
import {
  markRunWaitingForApproval,
  recordConfirmationResponse,
  validateConfirmationResponse,
} from "./approval";
import {
  buildAssistantMessageConfirmationMetadata,
  buildAssistantMessageSnapshotMetadata,
  resolveAssistantMessageProjection,
} from "./assistant-message-metadata";
import {
  finalizeTerminalSnapshotTrace,
  resolveTerminalStatusFromFinishedSnapshot,
} from "./snapshot";

export { expireApprovalWaitingRun } from "./run-recovery";
export { normalizeRetrievalSnapshot } from "./snapshot";
export {
  getRunApprovalPauseState,
  isApprovalWaitingRunExpired,
  isStaleActiveRun,
  synthesizeTerminalRunEvents,
  toTerminalJobStatus,
  toTerminalRunError,
} from "./run-state";

/**
 * A redelivered job found the run already claimed by an earlier delivery.
 * With `attempts: 1` the only way here is BullMQ stall redelivery, and a
 * "stalled" job's original execution can still be alive — stall detection
 * fires on a starved event loop, not just a dead worker. Never re-execute
 * the turn (a second execution runs the whole turn concurrently: duplicate
 * tool calls, artifacts, billing). Fresh heartbeat → the original still owns
 * the run, report a skip; stale heartbeat → run the same stale-run recovery
 * the read path uses and report the terminal state it lands on.
 */
async function resolveRedeliveredActiveRun(
  run: ChatThreadRunRecord,
  dependencies: {
    failStaleRun?: (run: ChatThreadRunRecord) => Promise<ChatThreadRunRecord>;
  } = {},
): Promise<ThreadChatRunJobResult> {
  if (run.status === "waiting_for_approval") {
    return {
      status: "waiting_for_approval",
      runId: run.id,
      assistantMessageId: run.assistantMessageId,
    };
  }
  if (!isStaleActiveRun(run)) {
    return {
      status: "skipped",
      runId: run.id,
      assistantMessageId: run.assistantMessageId,
    };
  }
  const failStaleRun = dependencies.failStaleRun ?? failRunIfStale;
  const recovered = (await failStaleRun(run)) ?? run;
  if (!isTerminalRunStatus(recovered.status)) {
    // Recovery saw the run advance under us (e.g. a heartbeat landed between
    // our reads) — whoever wrote that still owns the run.
    return {
      status: "skipped",
      runId: recovered.id,
      assistantMessageId: recovered.assistantMessageId,
    };
  }
  return {
    status: toTerminalJobStatus(recovered.status),
    runId: recovered.id,
    assistantMessageId: recovered.assistantMessageId,
    ...(recovered.errorCode ? { errorCode: recovered.errorCode } : {}),
    ...(recovered.errorMessage ? { errorMessage: recovered.errorMessage } : {}),
  };
}

type FinishRunInput = {
  run: ChatThreadRunRecord;
  status: "completed" | "failed" | "cancelled";
  userMessageId?: string | null;
  assistantMessageId?: string | null;
  snapshot?: ChatRunSnapshot;
  errorCode?: string | null;
  errorMessage?: string | null;
  /** How many credits this run cost; omitted settles to 0. */
  consumedCredits?: number;
};

/**
 * Whether a run reaching a terminal status should give up its thread sandbox
 * lease (shorten the sandbox TTL so the sweeper reclaims it soon).
 *
 * A `failed` run whose error is a model/upstream failure (timeout, rate limit,
 * provider error) keeps the lease: the sandbox and its /workspace are intact,
 * the failure had nothing to do with it, and the user's next message is almost
 * always a "continue" that would otherwise pay the full cold start again
 * (S7 of the sandbox cold-start recovery contract, issue #323). The sandbox
 * then lives out its normal TTL (<= 1 h) instead of the 5 min release window.
 * An MCP failure keeps it for the same reason.
 * `cancelled` runs and every other failure release as before.
 */
function shouldReleaseSandboxLeaseForFinishedRun(input: {
  status: FinishRunInput["status"];
  errorCode: string | null | undefined;
}) {
  if (input.status === "cancelled") return true;
  if (input.status !== "failed") return false;
  if (input.errorCode?.startsWith("MCP_")) return false;
  return !isModelUpstreamContentErrorCode(input.errorCode);
}

async function finishRunWithDependencies(
  input: FinishRunInput,
  dependencies: {
    finishRun: typeof finishChatThreadRun;
    releaseLease: typeof releaseSandboxLeaseForTerminalRun;
  },
) {
  const finished = await dependencies.finishRun({
    runId: input.run.id,
    teamId: input.run.teamId,
    workspaceId: input.run.workspaceId,
    status: input.status,
    userMessageId: input.userMessageId,
    assistantMessageId: input.assistantMessageId,
    snapshotJson: input.snapshot,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    consumedCredits: input.consumedCredits,
  });
  if (
    finished &&
    shouldReleaseSandboxLeaseForFinishedRun({
      status: input.status,
      errorCode: input.errorCode ?? finished.errorCode,
    })
  ) {
    await dependencies.releaseLease(finished, `chat_run_${input.status}`);
  }
  return finished;
}

/** The English fallback a suspended user's chat work is refused with (Issue
 * #783); clients localize by {@link ACCOUNT_SUSPENDED_CODE}. */
const ACCOUNT_SUSPENDED_MESSAGE = "This account has been suspended.";

/**
 * Refuses a new run for a suspended user before any run row is created (Issue
 * #783). `getOrCreateRun` calls this only after its idempotent hit, so a
 * replay of a run made before suspension still returns that run; only a
 * brand-new run is refused. The suspension record already blocks the HTTP
 * entry points; this closes the host/worker paths that reach `getOrCreateRun`
 * without passing one.
 */
async function assertRunStartNotSuspended(
  userId: string,
  isSuspended: (userId: string) => Promise<boolean> = isUserSuspended,
): Promise<void> {
  if (await isSuspended(userId)) {
    throw new ContentError(
      403,
      ACCOUNT_SUSPENDED_CODE,
      ACCOUNT_SUSPENDED_MESSAGE,
    );
  }
}

/**
 * Fails a queued run before it runs a model when its owner is suspended (Issue
 * #783): no model is called, the run reaches a terminal `failed` state (not
 * retried — the job runs with `attempts: 1`), task/ticket state is left for a
 * fresh run after restore. Returns the terminal run, or null when the user is
 * not suspended (the run proceeds) or the run was already terminalized by a
 * concurrent delivery (the caller falls through to its normal handling).
 */
async function failQueuedRunIfSuspended(
  run: ChatThreadRunRecord,
  dependencies: {
    isSuspended?: (userId: string) => Promise<boolean>;
    failRun?: typeof failRunBeforeMessages;
  } = {},
): Promise<ChatThreadRunRecord | null> {
  const isSuspended = dependencies.isSuspended ?? isUserSuspended;
  if (!(await isSuspended(run.userId))) return null;
  const failRun = dependencies.failRun ?? failRunBeforeMessages;
  return failRun(run, {
    code: ACCOUNT_SUSPENDED_CODE,
    message: ACCOUNT_SUSPENDED_MESSAGE,
  });
}

export class DurableChatRunService {
  async findLatestMessageLessFailure(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
  }): Promise<ThreadRunFailureSummary | null> {
    const workspace = await requireContentWorkspace(input);
    const scope = {
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
      userId: input.userId,
    };
    const run = await findLatestChatThreadRunSummary(scope);
    if (
      !run ||
      run.status !== "failed" ||
      run.assistantMessageId ||
      !(await isRunThreadViewable(scope, run))
    )
      return null;
    return {
      id: run.id,
      idempotencyKey: run.idempotencyKey,
      errorCode: run.errorCode ?? "CHAT_RUN_FAILED",
      errorMessage: sanitizeClientErrorMessage(
        run.errorMessage ?? "Chat run failed",
      ),
    };
  }

  async findRun(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
  }) {
    return findViewableRun(input);
  }

  async findActiveRun(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
  }) {
    const workspace = await requireContentWorkspace(input);
    const run = await findActiveChatThreadRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
    });
    if (!run) {
      return null;
    }
    const viewable = await isRunThreadViewable(
      {
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        threadId: input.threadId,
        userId: input.userId,
      },
      run,
    );
    if (!viewable) {
      return null;
    }
    const current = await failRunIfStale(run);
    return isActiveChatRunStatus(current.status) ? current : null;
  }

  async getOrCreateRun(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
    mode: ChatThreadRunMode;
    request:
      | StreamThreadEventInput
      | RefreshThreadInput
      | ResumeThreadInput
      | EditThreadInput;
    /** Queue priority of the run's job; unset runs ahead of any set value. */
    jobPriority?: number;
  }) {
    const workspace = await requireContentWorkspace(input);
    const existing = await findChatThreadRunByIdempotencyKey({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      idempotencyKey: input.idempotencyKey,
    });
    if (existing) {
      if (
        existing.threadId !== input.threadId ||
        existing.userId !== input.userId
      ) {
        throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
      }
      // A run that failed only because its user was suspended is not a real
      // prior result (Issue #783): once the user is restored, this same
      // idempotency key must start a genuinely fresh run instead of
      // resurrecting the terminal refusal. Resurrecting it loops the workspace
      // assistant — the Router re-pins the dead run and re-settles it every
      // tick, starving other batches, because the released batch keeps its key
      // (releasing never bumps `eval_attempts`, which would push the events
      // toward `unavailable`). Drop it and fall through to create a new one;
      // the gate below still refuses while the user is suspended, so a
      // still-suspended retry creates nothing.
      if (
        existing.status === "failed" &&
        existing.errorCode === ACCOUNT_SUSPENDED_CODE
      ) {
        await discardFailedChatThreadRun({
          runId: existing.id,
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
        });
      } else {
        return { run: existing, created: false };
      }
    }

    // A suspended user starts no new run (Issue #783). After the idempotent
    // hit above, so a replay of a run started before suspension still returns
    // it; nothing is created here.
    await assertRunStartNotSuspended(input.userId);

    // Only the host starts turns in a conversation it owns; refused here,
    // before a run row exists, and again by the turn preparer.
    const thread = await findThreadRecord({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
    });
    if (thread) assertTurnAllowedInThread(thread, input.request);

    const active = await findActiveChatThreadRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
    });
    if (active) {
      const currentActive = await failRunIfStale(active);
      if (isActiveChatRunStatus(currentActive.status)) {
        throw new ContentError(
          409,
          "CHAT_RUN_ALREADY_ACTIVE",
          "A chat run is already active for this thread",
        );
      }
      // A stale or completed approval pause has been terminalized; a new run may start.
    }

    const remainingActive = await findActiveChatThreadRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
    });
    if (remainingActive) {
      throw new ContentError(
        409,
        "CHAT_RUN_ALREADY_ACTIVE",
        "A chat run is already active for this thread",
      );
    }

    // A page title the turn cannot use is not stored (#793, design 5.8).
    const request = thread
      ? await withoutUnusablePageTitle(input.request, {
          userId: input.userId,
          thread,
        })
      : input.request;
    const requestJson = {
      ...request,
      mode: input.mode,
      idempotencyKey: input.idempotencyKey,
    } as DurableRunRequestSnapshot;
    const run = await createChatThreadRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      threadId: input.threadId,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      mode: input.mode,
      requestJson,
    }).catch(async (error: unknown) => {
      if (isUniqueConstraintError(error, ACTIVE_RUN_CONSTRAINT)) {
        throw new ContentError(
          409,
          "CHAT_RUN_ALREADY_ACTIVE",
          "A chat run is already active for this thread",
        );
      }
      throw error;
    });
    if (!run) {
      const existingRun = await findChatThreadRunByIdempotencyKey({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        idempotencyKey: input.idempotencyKey,
      });
      if (
        !existingRun ||
        existingRun.threadId !== input.threadId ||
        existingRun.userId !== input.userId
      ) {
        throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
      }
      return { run: existingRun, created: false };
    }
    let job: Awaited<ReturnType<typeof enqueueThreadChatRunJob>>;
    try {
      const payload = {
        runId: run.id,
        teamId: run.teamId,
        workspaceId: run.workspaceId,
        threadId: run.threadId,
        userId: run.userId,
      };
      job = input.jobPriority
        ? await enqueueThreadChatRunJob(payload, {
            priority: input.jobPriority,
          })
        : await enqueueThreadChatRunJob(payload);
    } catch (error) {
      await failRunBeforeMessages(run, {
        code: "CHAT_RUN_START_FAILED",
        message:
          error instanceof Error ? error.message : "Failed to start chat run.",
      });
      throw error;
    }
    const queuedRun = await markChatThreadRunQueued({
      runId: run.id,
      teamId: run.teamId,
      workspaceId: run.workspaceId,
      jobId: String(job.id),
    });

    return { run: queuedRun ?? run, created: true };
  }

  async stopRun(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
  }) {
    const run = await resolveOwnedRun(input);
    // On a lost race (the row is no longer stoppable when the cancel locks it)
    // re-resolve through the same owner-gated lookup.
    return this.cancelResolvedRun(run, () => resolveOwnedRun(input));
  }

  /**
   * Stop a run by its id with no authorization, for account-level revocation
   * (Issue #783). A suspended user may already have been removed from the run's
   * workspace while a run is still live, so the owner-gated `stopRun` would
   * 404 and leave the run executing. This shares `stopRun`'s exact teardown
   * (cancellation fence, worker wake, finalization); it is internal and must
   * never back an HTTP route. Null when no such run exists.
   */
  async stopRunForRevocation(
    runId: string,
  ): Promise<ChatThreadRunRecord | null> {
    const run = await findChatThreadRunById({ runId });
    if (!run) {
      return null;
    }
    return this.cancelResolvedRun(run, async () => {
      const latest = await findChatThreadRunById({
        runId: run.id,
        teamId: run.teamId,
        workspaceId: run.workspaceId,
      });
      return latest ?? run;
    });
  }

  /**
   * The shared stop teardown, operating on a run already resolved (and, for
   * `stopRun`, already authorized). `rereadOnLostRace` returns the run's
   * current row when the cancel transaction finds it no longer stoppable, so
   * each caller re-reads it the way it first found it.
   */
  private async cancelResolvedRun(
    run: ChatThreadRunRecord,
    rereadOnLostRace: () => Promise<ChatThreadRunRecord>,
  ): Promise<ChatThreadRunRecord> {
    if (isTerminalRunStatus(run.status)) {
      return run;
    }
    // Persist the cancellation fence before waking the worker. Deliverable
    // publication locks this same row, so Stop and publish now have a single
    // database ordering instead of a signal-before-state race.
    const updated = await requestChatThreadRunCancel({
      runId: run.id,
      teamId: run.teamId,
      workspaceId: run.workspaceId,
    });
    if (!updated) {
      return rereadOnLostRace();
    }
    if (isTerminalRunStatus(updated.status)) {
      return updated;
    }
    await chatRunStreamManager.appendStop(run.streamKey);
    // Wake the worker running the turn now, rather than at its next status
    // poll: this is what lets an in-flight turn abort promptly instead of
    // running to completion after Stop.
    await chatRunStreamManager.publishCancel(run.id);
    if (run.status === "waiting_for_approval") {
      await cancelProposedConfirmationActions(run, {
        code: CLIENT_CANCELLED_CODE,
        message: CLIENT_CANCELLED_MESSAGE,
      });
    }
    return forceCancelStoppedRun(updated);
  }

  /**
   * Stop the chat run behind a `thread-chat-run` queue job — the
   * `POST /v1/jobs/:id/cancel` path. BullMQ cannot remove an active job, so
   * the cancel is the same durable stop as the thread stream's `:stop` key.
   *
   * The job id only names the run. Authorization is the stream stop's own:
   * `stopRun` → `resolveOwnedRun` (workspace access, then the run by its
   * idempotency key in that workspace, on that thread, initiated by the
   * caller), with workspace/thread/key read from the run row, never from job
   * data. The ownership check here only keeps a foreign run's workspace out
   * of the lookup; every rejection is the same 404 so existence never leaks.
   *
   * Returns the run after the cancellation fence is persisted (or as found,
   * when it was already terminal) without waiting for the worker to unwind.
   */
  async stopRunForJob(input: { jobId: string; userId: string }) {
    const runId = parseThreadChatRunJobId(input.jobId);
    const run = runId ? await findChatThreadRunById({ runId }) : null;
    if (
      !run ||
      run.userId !== input.userId ||
      (run.jobId !== null && run.jobId !== input.jobId)
    ) {
      throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
    }
    return this.stopRun({
      workspaceId: run.workspaceId,
      threadId: run.threadId,
      userId: input.userId,
      idempotencyKey: run.idempotencyKey,
    });
  }

  async stopRunAndReturn(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKeyWithStopSuffix: string;
  }) {
    const idempotencyKey = input.idempotencyKeyWithStopSuffix.slice(
      0,
      -SOURCEWEFT_WEB_RUN_STOP_SUFFIX.length,
    );
    const stopped = await this.stopRun({
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      userId: input.userId,
      idempotencyKey,
    });
    // Every stop result carries the run's own state (`threadRun`), so a caller
    // can see whether the run was cancelled or had already finished.
    if (stopped.status === "cancelled") {
      try {
        return {
          ...(await getRunResult(stopped)),
          threadRun: toStoppedThreadRun(stopped),
        };
      } catch (error) {
        if (error instanceof ContentError) {
          return buildStoppedRunFallback(stopped);
        }
        throw error;
      }
    }
    return waitForRunResult({
      run: stopped,
      timeoutMs: STOP_RESULT_WAIT_TIMEOUT_MS,
      requireTerminal: true,
      throwTerminalErrors: false,
    }).then(
      async (result) => {
        // The wait only returns the turn's result; read the terminal row it
        // observed for the run's final status.
        const latest = await findChatThreadRunById({
          runId: stopped.id,
          teamId: stopped.teamId,
          workspaceId: stopped.workspaceId,
        });
        return { ...result, threadRun: toStoppedThreadRun(latest ?? stopped) };
      },
      (error) => {
        if (error instanceof ContentError) {
          return findChatThreadRunById({
            runId: stopped.id,
            teamId: stopped.teamId,
            workspaceId: stopped.workspaceId,
          }).then(async (latest) => {
            const stoppedRun = isTerminalRunStatus(
              latest?.status ?? stopped.status,
            )
              ? (latest ?? stopped)
              : await forceCancelStoppedRun(latest ?? stopped);
            return buildStoppedRunFallback(stoppedRun);
          });
        }
        throw error;
      },
    );
  }

  async getRunResult(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
  }) {
    const run = await resolveOwnedRun(input);
    return waitForRunResult({
      run,
      timeoutMs: COMPLETE_RESULT_WAIT_TIMEOUT_MS,
      requireTerminal: true,
      throwTerminalErrors: true,
    });
  }

  async *attachRunEvents(input: {
    workspaceId: string;
    threadId: string;
    userId: string;
    idempotencyKey: string;
  }): AsyncGenerator<string> {
    let run = await resolveViewableRun(input);
    // A follower who is not the run's initiator (so not the thread's creator)
    // must not read the creator's private text in a replayed private tool event
    // (memory, or `chat_search` / `chat_read`).
    const forViewer = (payload: string) =>
      input.userId === run.userId
        ? payload
        : redactPrivateToolsFromSsePayload(payload);
    let offset = 0;
    let lastHeartbeatAt = Date.now();
    let sawErrorEvent = false;
    while (true) {
      const result = await chatRunStreamManager.getEvents(
        run.streamKey,
        offset,
      );
      offset = result.nextOffset;

      for (const event of result.events) {
        if (event.kind === "sse" && event.payload) {
          yield forViewer(event.payload);
          const payload = parseSsePayload(event.payload);
          if (payload?.type === "error") {
            sawErrorEvent = true;
          }
          if (payload?.type === "finish") {
            return;
          }
        }
      }

      if (result.events.length > 0) {
        lastHeartbeatAt = Date.now();
      }

      const attachState = await resolveAttachRunState({
        run,
        offset,
        sawErrorEvent,
      });
      run = attachState.run;
      sawErrorEvent = attachState.sawErrorEvent;
      if (attachState.terminalEvents) {
        for (const event of attachState.terminalEvents) {
          yield forViewer(event);
        }
        return;
      }

      if (Date.now() - lastHeartbeatAt >= ATTACH_HEARTBEAT_MS) {
        lastHeartbeatAt = Date.now();
        yield ": heartbeat\n\n";
      }

      await wait(ATTACH_POLL_MS);
    }
  }

  async appendRunEvent(input: {
    run: ChatThreadRunRecord;
    payload: string;
    snapshot?: ChatRunSnapshot;
  }) {
    const offset = await chatRunStreamManager.appendEvent(
      input.run.streamKey,
      input.payload,
    );
    await updateChatThreadRunProgress({
      runId: input.run.id,
      teamId: input.run.teamId,
      workspaceId: input.run.workspaceId,
      eventOffset: offset,
      snapshotJson: input.snapshot,
      returnRecord: false,
    });
  }

  async shouldCancel(run: ChatThreadRunRecord) {
    const error = await this.getRunStopError(run);
    if (error && error.code !== CLIENT_CANCELLED_CODE) throw error;
    return Boolean(error);
  }

  async getRunStopError(run: ChatThreadRunRecord) {
    const current = await findChatThreadRunStopState({
      runId: run.id,
      teamId: run.teamId,
      workspaceId: run.workspaceId,
    });
    return toRunStopError(current);
  }

  async heartbeat(run: ChatThreadRunRecord) {
    return touchChatThreadRunHeartbeat({
      runId: run.id,
      teamId: run.teamId,
      workspaceId: run.workspaceId,
    });
  }

  async processRunJob(payload: ThreadChatRunJobPayload) {
    const run = await findChatThreadRunById({
      runId: payload.runId,
      teamId: payload.teamId,
      workspaceId: payload.workspaceId,
    });
    if (!run) {
      throw new ContentError(404, "CHAT_RUN_NOT_FOUND", "Chat run not found");
    }
    if (!isActiveChatRunStatus(run.status)) {
      return {
        status: toTerminalJobStatus(run.status),
        runId: run.id,
        assistantMessageId: run.assistantMessageId,
      };
    }

    if (run.status === "cancel_requested") {
      const cancelledRun = (await cancelRunBeforeMessages(run)) ?? run;
      return {
        status: "cancelled" as const,
        runId: cancelledRun.id,
        assistantMessageId: cancelledRun.assistantMessageId,
        errorCode: CLIENT_CANCELLED_CODE,
        errorMessage: CLIENT_CANCELLED_MESSAGE,
      };
    }
    if (run.status === "waiting_for_approval") {
      return {
        status: "waiting_for_approval" as const,
        runId: run.id,
        assistantMessageId: run.assistantMessageId,
      };
    }
    if (run.status === "running") {
      return resolveRedeliveredActiveRun(run);
    }

    // A user suspended while this run sat queued never reaches a model: it
    // fails here, terminal and un-retried, and resumes only as a fresh run
    // after restore (Issue #783).
    const suspendedFailure = await failQueuedRunIfSuspended(run);
    if (suspendedFailure) {
      return {
        status: toTerminalJobStatus(suspendedFailure.status),
        runId: suspendedFailure.id,
        assistantMessageId: suspendedFailure.assistantMessageId,
        ...(suspendedFailure.errorCode
          ? { errorCode: suspendedFailure.errorCode }
          : {}),
        ...(suspendedFailure.errorMessage
          ? { errorMessage: suspendedFailure.errorMessage }
          : {}),
      };
    }

    const running = await markChatThreadRunRunning({
      runId: run.id,
      teamId: run.teamId,
      workspaceId: run.workspaceId,
    });
    if (!running) {
      const latest =
        (await findChatThreadRunById({
          runId: run.id,
          teamId: run.teamId,
          workspaceId: run.workspaceId,
        })) ?? run;
      if (!isActiveChatRunStatus(latest.status)) {
        return {
          status: toTerminalJobStatus(latest.status),
          runId: latest.id,
          assistantMessageId: latest.assistantMessageId,
          ...(latest.errorCode ? { errorCode: latest.errorCode } : {}),
          ...(latest.errorMessage ? { errorMessage: latest.errorMessage } : {}),
        };
      }
      if (latest.status !== "cancel_requested") {
        // Lost the queued→running CAS to a concurrent delivery: same fencing
        // as the `running` branch above — only the CAS winner executes.
        return resolveRedeliveredActiveRun(latest);
      }
      const cancelledRun = (await cancelRunBeforeMessages(latest)) ?? latest;
      return {
        status: "cancelled" as const,
        runId: cancelledRun.id,
        assistantMessageId: cancelledRun.assistantMessageId,
        errorCode: CLIENT_CANCELLED_CODE,
        errorMessage: CLIENT_CANCELLED_MESSAGE,
      };
    }
    logChatRunStarted(running);
    return running;
  }

  async finishRun(input: FinishRunInput) {
    return finishRunWithDependencies(input, {
      finishRun: finishChatThreadRun,
      releaseLease: releaseSandboxLeaseForTerminalRun,
    });
  }

  async markWaitingForApproval(input: {
    run: ChatThreadRunRecord;
    assistantMessageId?: string | null;
    snapshot: ChatRunSnapshot;
    confirmationIds?: string[];
    requestedAt?: Date;
    expiresAt?: Date;
    /** How many credits this run has cost so far; see `finishChatThreadRun`. */
    consumedCredits?: number;
  }) {
    return markRunWaitingForApproval(input);
  }

  async validateConfirmationResponse(input: {
    workspaceId: string;
    userId: string;
    confirmationId: string;
    threadRunId?: string;
    assistantMessageId?: string;
  }) {
    return validateConfirmationResponse(input);
  }

  async recordConfirmationResponse(input: {
    run: ChatThreadRunRecord;
    confirmationId: string;
    confirmation: unknown;
  }) {
    return recordConfirmationResponse(input);
  }

  async expireWaitingApprovals(input: { limit?: number } = {}) {
    const runs = await listExpiredApprovalWaitingRuns({
      limit: input.limit ?? EXPIRED_APPROVAL_SWEEP_LIMIT,
    });
    const results = await Promise.allSettled(
      runs.map((run) => expireApprovalWaitingRun(run)),
    );
    const expired = results.filter(
      (result) =>
        result.status === "fulfilled" && result.value.status === "cancelled",
    ).length;
    const failed = results.length - expired;
    if (failed > 0) {
      logger.warn("Failed to expire some waiting approval chat runs", {
        attempted: results.length,
        expired,
        failed,
      });
    }
    return { attempted: runs.length, expired, failed };
  }

  /**
   * Fails active runs whose worker went silent. Stale recovery otherwise runs
   * only when someone reads or writes the thread, so a run whose worker died —
   * and whose stalled job was redelivered before the run looked stale — would
   * show a reply in progress for as long as nobody touched it.
   */
  async failStaleActiveRuns(input: { limit?: number; now?: Date } = {}) {
    const now = input.now ?? new Date();
    const runs = (
      await listSilentActiveRuns({
        limit: input.limit ?? STALE_ACTIVE_RUN_SWEEP_LIMIT,
        silentBefore: new Date(now.getTime() - ORPHANED_QUEUED_RUN_GRACE_MS),
      })
    ).filter((run) => isStaleActiveRun(run, now.getTime()));
    const results = await Promise.allSettled(
      runs.map((run) => failRunIfStale(run)),
    );
    const recovered = results.filter(
      (result) =>
        result.status === "fulfilled" &&
        isTerminalRunStatus(result.value.status),
    ).length;
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    if (failed > 0) {
      logger.warn("Failed to recover some stale chat runs", {
        attempted: runs.length,
        recovered,
        failed,
      });
    }
    return { attempted: runs.length, recovered, failed };
  }
}

export const durableChatRunService = new DurableChatRunService();

export const testExports = {
  assertRunStartNotSuspended,
  failQueuedRunIfSuspended,
  buildAssistantMessageSnapshotMetadata,
  finishRunWithDependencies,
  shouldReleaseSandboxLeaseForFinishedRun,
  buildAssistantMessageConfirmationMetadata,
  completeApprovalRunIfNoPendingConfirmations,
  failRunIfStale,
  failStaleActiveRunWithDependencies,
  finalizeTerminalSnapshotTrace,
  finishRunIfSnapshotIsTerminal,
  finishRunIfSnapshotIsTerminalWithDependencies,
  forceCancelStoppedRun,
  resolveAssistantMessageProjection,
  resolveRedeliveredActiveRun,
  resolveTerminalStatusFromFinishedSnapshot,
  resolveAttachRunState,
  shouldCompleteApprovalRunWithoutPendingConfirmations,
  waitForRunResult,
};
