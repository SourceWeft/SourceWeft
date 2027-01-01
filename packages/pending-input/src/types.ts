import type { PendingInputStatus } from "@sourceweft/contracts/pending-input";

export type PendingInputItemState = {
  id: string;
  threadId: string;
  authorUserId: string;
  status: PendingInputStatus;
  holdCode: string | null;
  steeredRunId: string | null;
  confirmedAt: Date | null;
  startedRunId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PendingInputEvent =
  | { type: "steer"; runId: string }
  | { type: "confirm" }
  | { type: "release"; holdCode: string | null }
  | { type: "claim_start" }
  | { type: "start_succeeded"; runId: string }
  | { type: "start_conflict" }
  | { type: "start_rejected"; holdCode: string }
  | { type: "hold"; holdCode: string }
  | { type: "resume" }
  | { type: "withdraw" };

export const HOLD_PREVIOUS_RUN_FAILED = "previous_run_failed";
export const HOLD_STEER_CONTENT_FAILED = "steer_content_failed";
export const HOLD_START_FAILED = "start_failed";
