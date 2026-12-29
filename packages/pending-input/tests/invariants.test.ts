import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPendingInputEvent,
  decideDrain,
  decideSteer,
  isParkedOnUser,
  isTerminalPendingInput,
  type DrainTrigger,
  type PendingInputItemState,
  type ThreadDrainState,
} from "../src/index";

// mulberry32: a small, fast, seedable PRNG (public domain).
function mulberry32(seed: number): () => number {
  let state = seed;
  return function random() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)];
  assert.ok(item !== undefined, "pick called with an empty array");
  return item;
}

type World = {
  items: PendingInputItemState[];
  activeRun: { runId: string; ownerUserId: string } | null;
  parkedOnUser: boolean;
  lastRunOutcome: "completed" | "cancelled" | "failed" | null;
  now: Date;
  itemSeq: number;
  runSeq: number;
  runOwners: Map<string, string>;
  startedOrder: Map<string, number>;
  startCounter: number;
};

function createWorld(now: Date): World {
  return {
    items: [],
    activeRun: null,
    parkedOnUser: false,
    lastRunOutcome: null,
    now,
    itemSeq: 0,
    runSeq: 0,
    runOwners: new Map(),
    startedOrder: new Map(),
    startCounter: 0,
  };
}

function applyEvent(
  world: World,
  itemId: string,
  event: Parameters<typeof applyPendingInputEvent>[1],
  context: string,
): PendingInputItemState {
  const index = world.items.findIndex((item) => item.id === itemId);
  const current = world.items[index];
  assert.ok(current !== undefined, `${context}: unknown item ${itemId}`);
  const result = applyPendingInputEvent(current, event, world.now);
  assert.ok(
    result.ok,
    `harness applied an illegal transition (${context}): ${JSON.stringify(event)} on item ${itemId}`,
  );
  world.items[index] = result.item;
  return result.item;
}

function computeHead(world: World): ThreadDrainState["head"] {
  const candidates = world.items
    .filter((item) => item.status === "pending" || item.status === "starting")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const head = candidates[0];
  if (head === undefined) {
    return null;
  }
  return {
    id: head.id,
    status: head.status as "pending" | "starting",
    holdCode: head.holdCode,
    updatedAt: head.updatedAt,
  };
}

function computeState(world: World): ThreadDrainState {
  return {
    hasActiveRun: world.activeRun !== null,
    parkedOnUser: world.parkedOnUser,
    lastRunOutcome: world.lastRunOutcome,
    head: computeHead(world),
    now: world.now,
  };
}

function startItem(world: World, itemId: string, context: string): void {
  const item = world.items.find((entry) => entry.id === itemId);
  assert.ok(item, `${context}: start_head named an unknown item ${itemId}`);
  applyEvent(world, itemId, { type: "claim_start" }, context);
  const runId = `r${world.runSeq++}`;
  applyEvent(world, itemId, { type: "start_succeeded", runId }, context);
  world.activeRun = { runId, ownerUserId: item!.authorUserId };
  world.runOwners.set(runId, item!.authorUserId);
  world.startedOrder.set(itemId, world.startCounter++);
  world.parkedOnUser = false;
}

function processDrainAction(
  world: World,
  trigger: DrainTrigger,
  context: string,
): void {
  const state = computeState(world);
  const action = decideDrain(trigger, state);
  if (action.type === "start_head") {
    startItem(world, action.itemId, context);
  } else if (action.type === "hold_head") {
    applyEvent(world, action.itemId, { type: "hold", holdCode: action.holdCode }, context);
  }
}

function endActiveRun(
  world: World,
  outcome: "completed" | "cancelled" | "failed",
  finishReason: string | null,
  endedByUser: boolean,
  context: string,
): void {
  if (world.activeRun === null) {
    return;
  }
  const { runId } = world.activeRun;
  for (const item of world.items) {
    if (item.steeredRunId === runId && item.confirmedAt === null) {
      applyEvent(world, item.id, { type: "release", holdCode: null }, context);
    }
  }
  world.activeRun = null;
  world.lastRunOutcome = outcome;
  world.parkedOnUser = isParkedOnUser({ status: outcome, finishReason, endedByUser });
}

function steerEligiblePending(world: World): void {
  if (world.activeRun === null) {
    return;
  }
  const run = {
    runId: world.activeRun.runId,
    ownerUserId: world.activeRun.ownerUserId,
    status: "running",
    userChat: true,
    settingsKey: "k",
    sourceScopeIds: [] as string[],
    usableInputTokens: null,
  };
  for (const item of world.items.filter((entry) => entry.status === "pending")) {
    const disposition = decideSteer(
      {
        authorUserId: item.authorUserId,
        holdCode: item.holdCode,
        usesCommandOrSkill: false,
        settingsKey: "k",
        mentionedSourceIds: [],
        estimatedTokens: null,
      },
      run,
    );
    if (disposition.kind === "steer") {
      applyEvent(world, item.id, { type: "steer", runId: run.runId }, "steer_pending");
    }
  }
}

function confirmSteered(world: World): void {
  for (const item of world.items.filter(
    (entry) => entry.status === "steered" && entry.confirmedAt === null,
  )) {
    applyEvent(world, item.id, { type: "confirm" }, "confirm_steered");
  }
}

function stepEnqueue(world: World, rng: () => number): void {
  const authorUserId = rng() < 0.5 ? "u1" : "u2";
  const id = `p${world.itemSeq++}`;
  const item: PendingInputItemState = {
    id,
    threadId: "t1",
    authorUserId,
    status: "pending",
    holdCode: null,
    steeredRunId: null,
    confirmedAt: null,
    startedRunId: null,
    createdAt: world.now,
    updatedAt: world.now,
  };
  world.items.push(item);
  processDrainAction(world, "enqueue", "enqueue");
}

function stepWithdraw(world: World, rng: () => number): void {
  const pending = world.items.filter((item) => item.status === "pending");
  if (pending.length === 0) {
    return;
  }
  const target = pick(rng, pending);
  applyEvent(world, target.id, { type: "withdraw" }, "withdraw");
  processDrainAction(world, "head_withdrawn", "withdraw");
}

function stepRecovery(world: World): void {
  processDrainAction(world, "recovery", "recovery");
}

function stepSteerPending(world: World): void {
  steerEligiblePending(world);
}

function stepConfirmSteered(world: World): void {
  confirmSteered(world);
}

function stepRunComplete(world: World): void {
  if (world.activeRun === null) {
    return;
  }
  endActiveRun(world, "completed", null, false, "run_complete");
  processDrainAction(world, "run_ended", "run_complete");
}

function stepRunFail(world: World): void {
  if (world.activeRun === null) {
    return;
  }
  endActiveRun(world, "failed", null, false, "run_fail");
  processDrainAction(world, "run_ended", "run_fail");
}

function stepRunCancel(world: World): void {
  if (world.activeRun === null) {
    return;
  }
  endActiveRun(world, "cancelled", null, true, "run_cancel");
  processDrainAction(world, "run_ended", "run_cancel");
}

function stepRunQuestionEnd(world: World, rng: () => number): void {
  if (world.activeRun === null) {
    return;
  }
  const finishReason =
    rng() < 0.5 ? "user_question_requested" : "tool_confirmation_requested";
  endActiveRun(world, "completed", finishReason, false, "run_question_end");
  processDrainAction(world, "run_ended", "run_question_end");
}

function stepQuestionsEnded(world: World): void {
  if (!world.parkedOnUser) {
    return;
  }
  world.parkedOnUser = false;
  processDrainAction(world, "questions_ended", "questions_ended");
}

function stepResume(world: World): void {
  const head = computeHead(world);
  if (head === null || head.holdCode === null) {
    return;
  }
  applyEvent(world, head.id, { type: "resume" }, "resume");
  processDrainAction(world, "resume", "resume");
}

function stepCrash(world: World): void {
  if (world.activeRun === null) {
    return;
  }
  // Unconfirmed steered items of the crashed run are released, then the
  // thread is drained as a failed run ending.
  endActiveRun(world, "failed", null, false, "crash");
  processDrainAction(world, "run_ended", "crash");
}

const STEP_FUNCTIONS: Array<(world: World, rng: () => number) => void> = [
  stepEnqueue,
  stepWithdraw,
  stepRecovery,
  stepSteerPending,
  stepConfirmSteered,
  stepRunComplete,
  stepRunFail,
  stepRunCancel,
  stepRunQuestionEnd,
  stepQuestionsEnded,
  stepResume,
  stepCrash,
];

function checkInvariants(
  world: World,
  sequenceIndex: number,
  stepIndex: number,
  label: string,
): void {
  const where = `seq ${sequenceIndex} step ${stepIndex} (${label})`;

  // I2: never both steered into a run and started as its own run.
  for (const item of world.items) {
    assert.ok(
      !(item.steeredRunId !== null && item.startedRunId !== null),
      `I2 violated at ${where}: item ${item.id} has steeredRunId=${item.steeredRunId} and startedRunId=${item.startedRunId}`,
    );
  }

  // I3: a steered item's author matches the author who started that run.
  for (const item of world.items) {
    if (item.steeredRunId !== null) {
      const owner = world.runOwners.get(item.steeredRunId);
      assert.equal(
        item.authorUserId,
        owner,
        `I3 violated at ${where}: item ${item.id} (author ${item.authorUserId}) steered into run ${item.steeredRunId} owned by ${owner}`,
      );
    }
  }

  // I4: items that start their own run do so in creation (queue) order.
  const started = world.items
    .filter((item) => item.startedRunId !== null)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (let i = 1; i < started.length; i++) {
    const earlier = started[i - 1];
    const later = started[i];
    assert.ok(earlier !== undefined && later !== undefined, `I4 check at ${where}: index out of range`);
    const prevOrder = world.startedOrder.get(earlier.id);
    const curOrder = world.startedOrder.get(later.id);
    assert.ok(
      prevOrder !== undefined && curOrder !== undefined && prevOrder < curOrder,
      `I4 violated at ${where}: item ${earlier.id} (created earlier) started at order ${prevOrder}, item ${later.id} started at order ${curOrder}`,
    );
  }

  // I5: when nothing blocks draining, there is no item that should have
  // started but didn't (the harness must have already drained it).
  const state = computeState(world);
  if (!state.hasActiveRun && !state.parkedOnUser && (state.head === null || state.head.holdCode === null)) {
    const action = decideDrain("recovery", state);
    assert.notEqual(
      action.type,
      "start_head",
      `I5 violated at ${where}: decideDrain("recovery", …) still returns start_head — the harness left a startable item undrained`,
    );
  }
}

function convergeToTerminal(world: World, sequenceIndex: number): void {
  const MAX_STEPS = 200;
  let step = 0;
  while (
    step < MAX_STEPS &&
    world.items.some((item) => !isTerminalPendingInput(item))
  ) {
    step++;
    world.now = new Date(world.now.getTime() + 1000);

    if (world.parkedOnUser) {
      world.parkedOnUser = false;
      processDrainAction(world, "questions_ended", "converge:questions_ended");
      continue;
    }

    const head = computeHead(world);
    if (head !== null && head.holdCode !== null) {
      applyEvent(world, head.id, { type: "resume" }, "converge:resume");
      processDrainAction(world, "resume", "converge:resume");
      continue;
    }

    if (world.activeRun === null) {
      processDrainAction(world, "recovery", "converge:recovery");
      continue;
    }

    // There is an active run: give its owner's pending items a chance to
    // steer in, confirm them, then let the run complete so the next head
    // (if any) can be drained on the next iteration.
    steerEligiblePending(world);
    confirmSteered(world);
    endActiveRun(world, "completed", null, false, "converge:run_complete");
    processDrainAction(world, "run_ended", "converge:run_complete");
  }

  for (const item of world.items) {
    assert.ok(
      isTerminalPendingInput(item),
      `I1 violated for seq ${sequenceIndex}: item ${item.id} is not terminal after ${step} convergence steps ` +
        `(status=${item.status}, holdCode=${item.holdCode}, steeredRunId=${item.steeredRunId}, confirmedAt=${item.confirmedAt}, startedRunId=${item.startedRunId})`,
    );
  }
}

test("pending-input invariants hold over 500 random 60-step sequences", () => {
  const SEEDED_RNG_SEED = 20261229;
  const SEQUENCE_COUNT = 500;
  const STEPS_PER_SEQUENCE = 60;

  const rng = mulberry32(SEEDED_RNG_SEED);
  const start = Date.now();

  for (let sequenceIndex = 0; sequenceIndex < SEQUENCE_COUNT; sequenceIndex++) {
    const world = createWorld(new Date("2026-12-29T00:00:00Z"));

    for (let stepIndex = 0; stepIndex < STEPS_PER_SEQUENCE; stepIndex++) {
      const deltaMs = 1 + Math.floor(rng() * 5000);
      world.now = new Date(world.now.getTime() + deltaMs);

      const stepFn = pick(rng, STEP_FUNCTIONS);
      stepFn(world, rng);

      checkInvariants(world, sequenceIndex, stepIndex, stepFn.name);
    }

    convergeToTerminal(world, sequenceIndex);
  }

  const elapsedMs = Date.now() - start;
  assert.ok(
    elapsedMs < 10_000,
    `invariant sweep over ${SEQUENCE_COUNT}x${STEPS_PER_SEQUENCE} steps took ${elapsedMs}ms, expected under 10s`,
  );
});
