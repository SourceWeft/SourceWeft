import assert from "node:assert/strict";
import { DelayedError, WaitingError } from "bullmq";
import { test, vi } from "vitest";
import type { DrainableJob } from "./drain-job";
import { createDrainJobRunner } from "./drain-job";
import type { DrainCapability } from "./job-drain-capabilities";

function fakeJob(name: string, overrides: Partial<DrainableJob> = {}) {
  return {
    id: `${name}-1`,
    name,
    token: `token-${name}`,
    moveToWait: vi.fn(async () => 1),
    ...overrides,
  } as DrainableJob & { moveToWait: ReturnType<typeof vi.fn> };
}

const classes: Record<string, DrainCapability> = {
  chat: "chat-turn",
  sync: "rerunnable",
  email: "run-once",
};

const runner = () =>
  createDrainJobRunner({ capabilityOf: (name) => classes[name] ?? "run-once" });

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("passes the result and the error through", async () => {
  const jobs = runner();
  assert.equal(
    await jobs.run(fakeJob("sync"), async () => "ok"),
    "ok",
  );
  const failure = new Error("boom");
  await assert.rejects(
    jobs.run(fakeJob("sync"), async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(jobs.active(), { chatTurn: 0, rerunnable: 0, runOnce: 0 });
});

test("a DelayedError passes through unchanged", async () => {
  const jobs = runner();
  const delayed = new DelayedError();
  await assert.rejects(
    jobs.run(fakeJob("sync"), async () => {
      throw delayed;
    }),
    (error) => error === delayed,
  );
});

test("counts active jobs by class", async () => {
  const jobs = runner();
  const gate = deferred<void>();
  const running = ["chat", "sync", "sync", "email"].map((name) =>
    jobs.run(fakeJob(name), () => gate.promise),
  );
  assert.deepEqual(jobs.active(), { chatTurn: 1, rerunnable: 2, runOnce: 1 });
  gate.resolve();
  await Promise.all(running);
  assert.deepEqual(jobs.active(), { chatTurn: 0, rerunnable: 0, runOnce: 0 });
});

test("waits for chat turns and run-once jobs, not for rerunnable ones", async () => {
  const jobs = runner();
  const chat = deferred<void>();
  const email = deferred<void>();
  void jobs.run(fakeJob("sync"), () => new Promise(() => {}));
  const chatRun = jobs.run(fakeJob("chat"), () => chat.promise);
  const emailRun = jobs.run(fakeJob("email"), () => email.promise);
  let only = false;
  void jobs.whenOnlyRerunnableRemain().then(() => (only = true));
  chat.resolve();
  await chatRun;
  await Promise.resolve();
  assert.equal(only, false);
  email.resolve();
  await emailRun;
  await vi.waitFor(() => assert.equal(only, true));
});

test("resolves at once when only rerunnable jobs are active", async () => {
  const jobs = runner();
  void jobs.run(fakeJob("sync"), () => new Promise(() => {}));
  await jobs.whenOnlyRerunnableRemain();
});

test("a job that starts after the wait began is still counted and returned", async () => {
  const jobs = runner();
  const waiting = jobs.whenOnlyRerunnableRemain();
  const late = fakeJob("sync");
  const lateRun = jobs.run(late, () => new Promise(() => {}));
  await waiting;
  assert.deepEqual(await jobs.returnRemaining(), { returned: 1, failed: 0 });
  await assert.rejects(lateRun, WaitingError);
});

test("returns rerunnable jobs and leaves the others running", async () => {
  const jobs = runner();
  const sync = fakeJob("sync");
  const chat = fakeJob("chat");
  const email = fakeJob("email");
  const syncRun = jobs.run(sync, () => new Promise(() => {}));
  void jobs.run(chat, () => new Promise(() => {}));
  void jobs.run(email, () => new Promise(() => {}));
  assert.deepEqual(await jobs.returnRemaining(), { returned: 1, failed: 0 });
  assert.deepEqual(sync.moveToWait.mock.calls, [["token-sync"]]);
  assert.equal(chat.moveToWait.mock.calls.length, 0);
  assert.equal(email.moveToWait.mock.calls.length, 0);
  await assert.rejects(syncRun, WaitingError);
  assert.deepEqual(jobs.active(), { chatTurn: 1, rerunnable: 0, runOnce: 1 });
});

test("a job that already finished is not returned", async () => {
  const jobs = runner();
  const sync = fakeJob("sync");
  await jobs.run(sync, async () => "done");
  assert.deepEqual(await jobs.returnRemaining(), { returned: 0, failed: 0 });
  assert.equal(sync.moveToWait.mock.calls.length, 0);
});

test("a failed return leaves the job running and is reported", async () => {
  const reported: string[] = [];
  const jobs = createDrainJobRunner({
    capabilityOf: () => "rerunnable",
    onReturnFailed: (job, error) => reported.push(`${job.name}:${error.message}`),
  });
  const gate = deferred<string>();
  const lost = fakeJob("sync", {
    moveToWait: vi.fn(async () => {
      throw new Error("Missing lock");
    }),
  });
  const noToken = fakeJob("other", { token: undefined });
  const lostRun = jobs.run(lost, () => gate.promise);
  void jobs.run(noToken, () => new Promise(() => {}));
  assert.deepEqual(await jobs.returnRemaining(), { returned: 0, failed: 2 });
  assert.equal(noToken.moveToWait.mock.calls.length, 0);
  assert.equal(reported.length, 2);
  assert.match(reported[0]!, /^sync:Missing lock$/);
  gate.resolve("finished anyway");
  assert.equal(await lostRun, "finished anyway");
});

test("a job that finishes while another is being returned is skipped", async () => {
  const reported: string[] = [];
  const jobs = createDrainJobRunner({
    capabilityOf: () => "rerunnable",
    onReturnFailed: (job) => reported.push(job.name),
  });
  const held = deferred<unknown>();
  const first = fakeJob("first", { moveToWait: vi.fn(() => held.promise) });
  const secondProcess = deferred<string>();
  const second = fakeJob("second");

  const firstRun = jobs.run(first, () => new Promise(() => {}));
  const secondRun = jobs.run(second, () => secondProcess.promise);

  // returnRemaining takes a snapshot, then suspends awaiting the first job's
  // moveToWait. The second job finishes while that await is open.
  const returning = jobs.returnRemaining();
  await Promise.resolve();
  secondProcess.resolve("done");
  await secondRun;

  held.resolve(1);
  const result = await returning;

  assert.deepEqual(result, { returned: 1, failed: 0 });
  assert.equal(second.moveToWait.mock.calls.length, 0);
  assert.equal(reported.length, 0);
  await assert.rejects(firstRun, WaitingError);
});

test("a throwing failure callback does not stop the remaining returns", async () => {
  const jobs = createDrainJobRunner({
    capabilityOf: () => "rerunnable",
    onReturnFailed: (job) => {
      if (!job.token) throw new Error("callback boom");
    },
  });
  const noToken = fakeJob("first", { token: undefined });
  const good = fakeJob("second");
  void jobs.run(noToken, () => new Promise(() => {}));
  const goodRun = jobs.run(good, () => new Promise(() => {}));

  assert.deepEqual(await jobs.returnRemaining(), { returned: 1, failed: 1 });
  assert.deepEqual(good.moveToWait.mock.calls, [["token-second"]]);
  await assert.rejects(goodRun, WaitingError);
});

test("a synchronous throw from the job is passed through and not left active", async () => {
  const jobs = runner();
  const failure = new Error("sync boom");
  await assert.rejects(
    jobs.run(fakeJob("sync"), () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(jobs.active(), { chatTurn: 0, rerunnable: 0, runOnce: 0 });
});

test("a returned job's old execution failing later is not an unhandled rejection", async () => {
  const jobs = runner();
  const gate = deferred<void>();
  const unhandled = vi.fn();
  process.once("unhandledRejection", unhandled);
  const run = jobs.run(fakeJob("sync"), () => gate.promise);
  await jobs.returnRemaining();
  await assert.rejects(run, WaitingError);
  gate.reject(new Error("late failure"));
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", unhandled);
  assert.equal(unhandled.mock.calls.length, 0);
});
