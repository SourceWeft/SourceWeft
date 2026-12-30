import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { createDrainController } from "./drain-controller";
import type { ActiveJobCounts } from "./drain-job";
import {
  createWorkerShutdown,
  DRAIN_IDLE_CLOSE_MS,
  DRAIN_RETURN_MS,
  DRAIN_SETTLE_MS,
  drainWorkerForShutdown,
} from "./shutdown";

afterEach(() => {
  vi.useRealTimers();
});

function fakeJobs(counts: ActiveJobCounts) {
  return {
    counts,
    active: vi.fn(() => ({ ...counts })),
    whenOnlyRerunnableRemain: vi.fn(() => Promise.resolve()),
    returnRemaining: vi.fn(async () => ({ returned: 0, failed: 0 })),
  };
}
const idle = { chatTurn: 0, rerunnable: 0, runOnce: 0 };

test("with nothing running it ends at once and interrupts nothing", async () => {
  vi.useFakeTimers();
  const jobs = fakeJobs(idle);
  const interrupt = vi.fn(() => 0);
  const log = vi.fn();

  const result = await drainWorkerForShutdown({
    closeWorkers: () => Promise.resolve(),
    drain: createDrainController(),
    limitMs: 5_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log,
  });

  assert.deepEqual(result, {
    outcome: "drained",
    activeAtStart: 0,
    finished: 0,
    interrupted: 0,
    returned: 0,
    left: 0,
  });
  assert.equal(interrupt.mock.calls.length, 0);
  assert.equal(jobs.returnRemaining.mock.calls.length, 0);
  assert.deepEqual(log.mock.calls, [
    ["Worker drain started", { activeJobs: 0, limitSeconds: 5 }],
    ["Worker drain ended", result],
  ]);
});

test("jobs that finish before the limit end the drain early", async () => {
  vi.useFakeTimers();
  const jobs = fakeJobs({ chatTurn: 0, rerunnable: 2, runOnce: 0 });
  const interrupt = vi.fn(() => 0);

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
    drain: createDrainController(),
    limitMs: 3_000_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(1_000);
  const result = await draining;

  assert.equal(result.outcome, "drained");
  assert.equal(result.finished, 2);
  assert.equal(interrupt.mock.calls.length, 0);
});

test("at the limit chat turns are interrupted first, then the rest is returned", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 2, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  const order: string[] = [];
  let resolveClosing!: () => void;
  const closeWorkers = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveClosing = resolve;
      }),
  );
  const interrupt = vi.fn(() => {
    order.push("interrupt");
    counts.chatTurn = 0;
    return 2;
  });
  jobs.whenOnlyRerunnableRemain = vi.fn(() => {
    order.push("whenOnlyRerunnableRemain");
    return Promise.resolve();
  });
  jobs.returnRemaining = vi.fn(async () => {
    order.push("returnRemaining");
    counts.rerunnable = 0;
    resolveClosing();
    return { returned: 1, failed: 0 };
  });

  const draining = drainWorkerForShutdown({
    closeWorkers,
    drain: createDrainController(),
    limitMs: 5_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(4_999);
  assert.equal(interrupt.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(interrupt.mock.calls.length, 1);

  const result = await draining;

  assert.deepEqual(order, [
    "interrupt",
    "whenOnlyRerunnableRemain",
    "returnRemaining",
  ]);
  assert.deepEqual(result, {
    outcome: "limit_reached",
    activeAtStart: 3,
    finished: 0,
    interrupted: 2,
    returned: 1,
    left: 0,
  });
});

test("jobs that ended before the limit are counted as finished", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 2, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  const interrupt = vi.fn(() => {
    counts.chatTurn = 0;
    return 2;
  });
  setTimeout(() => {
    counts.rerunnable = 0;
  }, 2_000);

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 5_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(5_000);
  await vi.advanceTimersByTimeAsync(DRAIN_SETTLE_MS + DRAIN_RETURN_MS);
  const result = await draining;

  assert.equal(result.finished, 1);
  assert.equal(result.interrupted, 2);
});

test("returns the rest and reports what is left when a chat turn does not end", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 1, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  jobs.whenOnlyRerunnableRemain = vi.fn(() => new Promise<void>(() => {}));
  jobs.returnRemaining = vi.fn(async () => {
    counts.rerunnable = 0;
    return { returned: 1, failed: 0 };
  });
  const interrupt = vi.fn(() => 1);

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 1_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  let resolved = false;
  void draining.then(() => (resolved = true));

  await vi.advanceTimersByTimeAsync(1_000 + 9_999);
  assert.equal(jobs.returnRemaining.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(jobs.returnRemaining.mock.calls.length, 1);

  // A chat turn is still running, so the drain does not idle for the return
  // window: it resolves as soon as returnRemaining has, without advancing it.
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(resolved, true);
  const result = await draining;

  assert.equal(result.left, 1);
  assert.equal(result.returned, 1);
});

test("waits for the queue library to close after returning when nothing is left", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  let resolveClosing!: () => void;
  const closeWorkers = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveClosing = resolve;
      }),
  );
  jobs.returnRemaining = vi.fn(async () => {
    counts.rerunnable = 0;
    setTimeout(() => resolveClosing(), 500);
    return { returned: 1, failed: 0 };
  });

  const draining = drainWorkerForShutdown({
    closeWorkers,
    drain: createDrainController(),
    limitMs: 1_000,
    jobs,
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
  });

  let resolved = false;
  void draining.then(() => (resolved = true));

  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(jobs.returnRemaining.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(499);
  assert.equal(resolved, false);
  await vi.advanceTimersByTimeAsync(1);
  const result = await draining;

  assert.equal(resolved, true);
  assert.deepEqual(result, {
    outcome: "limit_reached",
    activeAtStart: 1,
    finished: 0,
    interrupted: 0,
    returned: 1,
    left: 0,
  });
});

test("a close that rejects after the return wait timed out is not an unhandled rejection", async () => {
  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  let rejectClosing!: (error: Error) => void;
  const closeWorkers = vi.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectClosing = reject;
      }),
  );
  jobs.returnRemaining = vi.fn(async () => {
    counts.rerunnable = 0;
    return { returned: 1, failed: 0 };
  });
  const unhandled = vi.fn();
  process.once("unhandledRejection", unhandled);

  const result = await drainWorkerForShutdown({
    closeWorkers,
    drain: createDrainController(),
    limitMs: 10,
    settleMs: 10,
    returnMs: 10,
    jobs,
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
  });

  assert.equal(result.returned, 1);
  assert.equal(result.left, 0);

  rejectClosing(new Error("late close failure"));
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", unhandled);
  assert.equal(unhandled.mock.calls.length, 0);
});

test("an idle worker exits 30 seconds after its last job when the queues never close", async () => {
  vi.useFakeTimers();
  const jobs = fakeJobs(idle);
  const interrupt = vi.fn(() => 0);
  const log = vi.fn();

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 3_000_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log,
  });

  let resolved = false;
  void draining.then(() => (resolved = true));

  await vi.advanceTimersByTimeAsync(DRAIN_IDLE_CLOSE_MS - 1);
  assert.equal(resolved, false);
  await vi.advanceTimersByTimeAsync(1_001);
  const result = await draining;

  assert.equal(resolved, true);
  assert.deepEqual(result, {
    outcome: "drained",
    activeAtStart: 0,
    finished: 0,
    interrupted: 0,
    returned: 0,
    left: 0,
  });
  assert.equal(interrupt.mock.calls.length, 0);
  assert.equal(jobs.returnRemaining.mock.calls.length, 0);
  assert.ok(
    log.mock.calls.some(
      ([message, fields]) =>
        message === "Worker queues did not close after the last job ended" &&
        (fields as { waitedSeconds: number }).waitedSeconds ===
          DRAIN_IDLE_CLOSE_MS / 1000,
    ),
  );
});

test("a job that starts during the idle wait restarts it", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 0, runOnce: 0 };
  const jobs = fakeJobs(counts);

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 3_000_000,
    jobs,
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
  });

  let resolved = false;
  void draining.then(() => (resolved = true));

  // Idle for 20s, then a job runs for 5s, then idle again.
  await vi.advanceTimersByTimeAsync(20_000);
  counts.rerunnable = 1;
  await vi.advanceTimersByTimeAsync(5_000);
  counts.rerunnable = 0;

  // The idle clock restarted when the job ended: not resolved ~29s after...
  await vi.advanceTimersByTimeAsync(29_000);
  assert.equal(resolved, false);
  // ...and resolved by ~31s after it ended.
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(resolved, true);
});

test("a running job is never cut by the idle wait", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  const interrupt = vi.fn(() => 0);
  jobs.returnRemaining = vi.fn(async () => {
    counts.rerunnable = 0;
    return { returned: 1, failed: 0 };
  });

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 100_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(99_999);
  assert.equal(interrupt.mock.calls.length, 0);
  assert.equal(jobs.returnRemaining.mock.calls.length, 0);

  await vi.advanceTimersByTimeAsync(1);
  assert.equal(interrupt.mock.calls.length, 1);

  await vi.advanceTimersByTimeAsync(DRAIN_SETTLE_MS + DRAIN_RETURN_MS);
  const result = await draining;
  assert.equal(result.outcome, "limit_reached");
});

test("exits when returning jobs never completes", async () => {
  vi.useFakeTimers();
  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 1, runOnce: 0 };
  const jobs = fakeJobs(counts);
  jobs.returnRemaining = vi.fn(() => new Promise(() => {}));
  const interrupt = vi.fn(() => 0);

  const draining = drainWorkerForShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 1_000,
    jobs,
    interruptActiveChatRuns: interrupt,
    log: vi.fn(),
  });

  await vi.advanceTimersByTimeAsync(1_000 + 3_000);
  const result = await draining;

  assert.equal(result.returned, 0);
  assert.equal(result.left, 1);
});

test("the stop handler runs once and exits with 0 when nothing is left", async () => {
  vi.useFakeTimers();
  const closeWorkers = vi.fn(async () => {});
  const stopHeartbeat = vi.fn();
  const exit = vi.fn();
  const logError = vi.fn();

  const shutdown = createWorkerShutdown({
    closeWorkers,
    drain: createDrainController(),
    limitMs: 5_000,
    jobs: fakeJobs(idle),
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
    stopHeartbeat,
    exit,
    logError,
  });

  const first = shutdown();
  const second = shutdown();
  assert.equal(first, second);
  await first;

  assert.equal(stopHeartbeat.mock.calls.length, 1);
  assert.equal(closeWorkers.mock.calls.length, 1);
  assert.equal(exit.mock.calls.length, 1);
  assert.deepEqual(exit.mock.calls[0], [0]);
  assert.equal(logError.mock.calls.length, 0);
});

test("the stop handler exits with 1 when jobs are left or the drain throws", async () => {
  vi.useFakeTimers();

  const counts: ActiveJobCounts = { chatTurn: 0, rerunnable: 0, runOnce: 1 };
  const jobs = fakeJobs(counts);
  const exit = vi.fn();
  const shutdown = createWorkerShutdown({
    closeWorkers: () => new Promise(() => {}),
    drain: createDrainController(),
    limitMs: 1_000,
    jobs,
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
    stopHeartbeat: vi.fn(),
    exit,
    logError: vi.fn(),
  });

  const first = shutdown();
  await vi.advanceTimersByTimeAsync(1_000 + DRAIN_SETTLE_MS + DRAIN_RETURN_MS);
  await first;
  assert.deepEqual(exit.mock.calls[0], [1]);

  const closeWorkersThrows = vi.fn(() => {
    throw new Error("boom");
  });
  const logError2 = vi.fn();
  const exit2 = vi.fn();
  const shutdown2 = createWorkerShutdown({
    closeWorkers: closeWorkersThrows,
    drain: createDrainController(),
    limitMs: 5_000,
    jobs: fakeJobs(idle),
    interruptActiveChatRuns: vi.fn(() => 0),
    log: vi.fn(),
    stopHeartbeat: vi.fn(),
    exit: exit2,
    logError: logError2,
  });

  await shutdown2();

  assert.equal(logError2.mock.calls.length, 1);
  assert.equal(logError2.mock.calls[0]?.[0], "Worker drain failed");
  const loggedFields = logError2.mock.calls[0]?.[1] as Record<string, unknown>;
  assert.equal(loggedFields.error, "boom");
  assert.deepEqual(exit2.mock.calls[0], [1]);
});
