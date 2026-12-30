import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import { test } from "vitest";
import { connectionOptions } from "../shared/redis-connection";
import { createDrainJobRunner } from "./drain-job";

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a returned job goes to the head of the queue, keeps its attempts, and the next worker starts it at once", async () => {
  const queueName = `drain-return-${randomUUID()}`;
  const queue = new Queue(queueName, { connection: connectionOptions });
  const jobs = createDrainJobRunner({ capabilityOf: () => "rerunnable" });
  let first: Worker | undefined;
  let second: Worker | undefined;
  try {
    const jobA = await queue.add("A", {}, { attempts: 1 });
    await queue.add("B", {}, { attempts: 1 });

    const firstFailed: unknown[] = [];
    first = new Worker(
      queueName,
      (job) => jobs.run(job, () => new Promise(() => {})),
      { connection: connectionOptions, concurrency: 1, lockDuration: 5 * 60_000 },
    );
    first.on("failed", (_job, error) => firstFailed.push(error));

    await waitUntil(() => jobs.active().rerunnable === 1);

    const closeStartedAt = Date.now();
    const closing = first.close();
    assert.deepEqual(await jobs.returnRemaining(), { returned: 1, failed: 0 });
    await closing;
    assert.ok(Date.now() - closeStartedAt < 5_000);

    const secondWorkerStartedAt = Date.now();
    const processed: Array<{ name: string; attemptsMade: number }> = [];
    const secondFailed: unknown[] = [];
    let aStartedAt: number | undefined;
    second = new Worker(
      queueName,
      async (job) => {
        if (job.name === "A") aStartedAt = Date.now();
        processed.push({ name: job.name, attemptsMade: job.attemptsMade });
      },
      { connection: connectionOptions, concurrency: 1 },
    );
    second.on("failed", (_job, error) => secondFailed.push(error));

    await waitUntil(() => processed.length === 2);

    assert.deepEqual(
      processed.map((entry) => entry.name),
      ["A", "B"],
    );
    assert.equal(processed[0]!.attemptsMade, 0);
    assert.ok(aStartedAt !== undefined);
    assert.ok(aStartedAt! - secondWorkerStartedAt < 5_000);
    assert.equal(firstFailed.length, 0);
    assert.equal(secondFailed.length, 0);
    assert.equal(
      await (await queue.getJob(jobA.id!))!.getState(),
      "completed",
    );
  } finally {
    await first?.close();
    await second?.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("a closing worker keeps the lock of its running job", async () => {
  const queueName = `drain-lock-${randomUUID()}`;
  const queue = new Queue(queueName, { connection: connectionOptions });
  const jobs = createDrainJobRunner({ capabilityOf: () => "rerunnable" });
  let first: Worker | undefined;
  let second: Worker | undefined;
  try {
    const added = await queue.add("task", {});

    first = new Worker(
      queueName,
      (job) =>
        jobs.run(
          job,
          () =>
            new Promise((resolve) => setTimeout(() => resolve("first"), 6_000)),
        ),
      { connection: connectionOptions, concurrency: 1, lockDuration: 2_000 },
    );

    await waitUntil(() => jobs.active().rerunnable === 1);
    const closing = first.close();

    const secondCalled: string[] = [];
    const secondStalled: unknown[] = [];
    second = new Worker(
      queueName,
      async (job) => {
        secondCalled.push(job.name);
        return "second";
      },
      {
        connection: connectionOptions,
        concurrency: 1,
        lockDuration: 2_000,
        stalledInterval: 1_000,
      },
    );
    second.on("stalled", (jobId) => secondStalled.push(jobId));

    await closing;

    const job = await queue.getJob(added.id!);
    assert.equal(await job!.getState(), "completed");
    assert.equal(job!.returnvalue, "first");
    assert.equal(secondCalled.length, 0);
    assert.equal(secondStalled.length, 0);
  } finally {
    await first?.close();
    await second?.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});
