import { isUserPausedFinishReason } from "@sourceweft/contracts/agent-questions";
import { PENDING_INPUT_STARTING_STALE_MS } from "@sourceweft/contracts/pending-input";
import { HOLD_PREVIOUS_RUN_FAILED } from "./types";

export type DrainTrigger =
  | "run_ended"
  | "head_withdrawn"
  | "recovery"
  | "enqueue"
  | "resume"
  | "questions_ended";

export type ThreadDrainState = {
  hasActiveRun: boolean;
  parkedOnUser: boolean;
  lastRunOutcome: "completed" | "cancelled" | "failed" | null;
  head: {
    id: string;
    status: "pending" | "starting";
    holdCode: string | null;
    updatedAt: Date;
  } | null;
  now: Date;
};

export type DrainAction =
  | {
      type: "none";
      reason:
        | "active_run"
        | "empty"
        | "starting_in_progress"
        | "head_held"
        | "parked_on_user";
    }
  | { type: "start_head"; itemId: string }
  | { type: "hold_head"; itemId: string; holdCode: typeof HOLD_PREVIOUS_RUN_FAILED };

const AUTOMATIC_TRIGGERS: ReadonlySet<DrainTrigger> = new Set([
  "run_ended",
  "head_withdrawn",
  "recovery",
]);

export function decideDrain(
  trigger: DrainTrigger,
  state: ThreadDrainState,
): DrainAction {
  if (state.hasActiveRun) {
    return { type: "none", reason: "active_run" };
  }
  const head = state.head;
  if (head === null) {
    return { type: "none", reason: "empty" };
  }
  if (head.status === "starting") {
    const ageMs = state.now.getTime() - head.updatedAt.getTime();
    if (ageMs <= PENDING_INPUT_STARTING_STALE_MS) {
      return { type: "none", reason: "starting_in_progress" };
    }
    return { type: "start_head", itemId: head.id };
  }
  if (head.holdCode !== null) {
    return { type: "none", reason: "head_held" };
  }
  if (AUTOMATIC_TRIGGERS.has(trigger)) {
    if (state.parkedOnUser) {
      return { type: "none", reason: "parked_on_user" };
    }
    if (state.lastRunOutcome === "failed") {
      return {
        type: "hold_head",
        itemId: head.id,
        holdCode: HOLD_PREVIOUS_RUN_FAILED,
      };
    }
  }
  return { type: "start_head", itemId: head.id };
}

export function isParkedOnUser(
  run: { status: string; finishReason: string | null; endedByUser: boolean } | null,
): boolean {
  if (run === null) {
    return false;
  }
  return (
    run.status === "completed" &&
    isUserPausedFinishReason(run.finishReason) &&
    run.endedByUser === false
  );
}
