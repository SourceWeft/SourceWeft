import type { PendingInputEvent, PendingInputItemState } from "./types";

export type PendingInputTransitionResult =
  | { ok: true; item: PendingInputItemState }
  | { ok: false; reason: "illegal_transition" };

const ILLEGAL: PendingInputTransitionResult = {
  ok: false,
  reason: "illegal_transition",
};

function ok(item: PendingInputItemState): PendingInputTransitionResult {
  return { ok: true, item };
}

export function applyPendingInputEvent(
  item: PendingInputItemState,
  event: PendingInputEvent,
  now: Date,
): PendingInputTransitionResult {
  switch (event.type) {
    case "steer": {
      if (item.status !== "pending" || item.holdCode !== null) {
        return ILLEGAL;
      }
      return ok({
        ...item,
        status: "steered",
        steeredRunId: event.runId,
        updatedAt: now,
      });
    }
    case "confirm": {
      if (item.status !== "steered" || item.confirmedAt !== null) {
        return ILLEGAL;
      }
      return ok({ ...item, confirmedAt: now, updatedAt: now });
    }
    case "release": {
      if (item.status !== "steered" || item.confirmedAt !== null) {
        return ILLEGAL;
      }
      return ok({
        ...item,
        status: "pending",
        steeredRunId: null,
        holdCode: event.holdCode,
        updatedAt: now,
      });
    }
    case "claim_start": {
      if (item.status === "pending" && item.holdCode === null) {
        return ok({ ...item, status: "starting", updatedAt: now });
      }
      if (item.status === "starting") {
        return ok({ ...item, updatedAt: now });
      }
      return ILLEGAL;
    }
    case "start_succeeded": {
      if (item.status !== "starting") {
        return ILLEGAL;
      }
      return ok({
        ...item,
        status: "started",
        startedRunId: event.runId,
        updatedAt: now,
      });
    }
    case "start_conflict": {
      if (item.status !== "starting") {
        return ILLEGAL;
      }
      return ok({ ...item, status: "pending", updatedAt: now });
    }
    case "start_rejected": {
      if (item.status !== "starting") {
        return ILLEGAL;
      }
      return ok({
        ...item,
        status: "pending",
        holdCode: event.holdCode,
        updatedAt: now,
      });
    }
    case "hold": {
      if (item.status !== "pending") {
        return ILLEGAL;
      }
      return ok({ ...item, holdCode: event.holdCode, updatedAt: now });
    }
    case "resume": {
      if (item.status !== "pending") {
        return ILLEGAL;
      }
      return ok({ ...item, holdCode: null, updatedAt: now });
    }
    case "withdraw": {
      if (item.status !== "pending") {
        return ILLEGAL;
      }
      return ok({ ...item, status: "cancelled", updatedAt: now });
    }
  }
}

export function isTerminalPendingInput(item: PendingInputItemState): boolean {
  if (item.status === "started" || item.status === "cancelled") {
    return true;
  }
  return item.status === "steered" && item.confirmedAt !== null;
}
