import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "vitest";
import { routerBatchKey, selectNextBatch, type PendingTrigger } from "./batch";
import { batchKeyFor } from "../dispatch";

function row(input: {
  payerUserId: string;
  sourceKind: "member_message" | "worker_report";
  minutesAgo: number;
  id?: string;
}): PendingTrigger {
  return {
    id: input.id ?? randomUUID(),
    payerUserId: input.payerUserId,
    sourceKind: input.sourceKind,
    createdAt: new Date(Date.now() - input.minutesAgo * 60_000),
  };
}

test("a suspension that leaves eval_attempts unchanged reuses the batch key; only a bumped attempt changes it (#783)", () => {
  const id = randomUUID();
  // A suspension release never bumps eval_attempts (that would push the events
  // toward `unavailable`), so after restore the very same events derive the
  // identical batch key. That is exactly why the terminal suspension-refused
  // run under that key must be freed rather than re-keyed — reusing the key is
  // unavoidable, so the run must not survive to be resurrected.
  assert.equal(
    batchKeyFor([{ id, evalAttempts: 0 }]),
    batchKeyFor([{ id, evalAttempts: 0 }]),
  );
  // A genuine evaluation retry does bump the attempt, and that does change the
  // key (the normal path's way of never reusing a run's key).
  assert.notEqual(
    batchKeyFor([{ id, evalAttempts: 0 }]),
    batchKeyFor([{ id, evalAttempts: 1 }]),
  );
});

test("a group with a member_message is picked ahead of an older worker_report-only group", () => {
  const payerA = "payer-a";
  const payerB = "payer-b";
  const rows: PendingTrigger[] = [
    // A's events are both worker reports, and older than B's.
    row({ payerUserId: payerA, sourceKind: "worker_report", minutesAgo: 30 }),
    row({ payerUserId: payerA, sourceKind: "worker_report", minutesAgo: 20 }),
    // B has one, newer, member message.
    row({ payerUserId: payerB, sourceKind: "member_message", minutesAgo: 5 }),
  ];

  const batch = selectNextBatch(rows);
  assert.ok(batch);
  assert.equal(batch.payerUserId, payerB);
  assert.equal(batch.triggerIds.length, 1);
});

test("without any member_message, the oldest group's events go first", () => {
  const payerA = "payer-a";
  const payerB = "payer-b";
  const rows: PendingTrigger[] = [
    row({ payerUserId: payerB, sourceKind: "worker_report", minutesAgo: 5 }),
    row({ payerUserId: payerA, sourceKind: "worker_report", minutesAgo: 30 }),
  ];

  const batch = selectNextBatch(rows);
  assert.ok(batch);
  assert.equal(batch.payerUserId, payerA);
});

test("one payer with 25 pending events yields a batch of only 20", () => {
  const payer = "payer-a";
  const rows: PendingTrigger[] = Array.from({ length: 25 }, (_, i) =>
    row({
      payerUserId: payer,
      sourceKind: "worker_report",
      minutesAgo: 25 - i,
    }),
  );

  const batch = selectNextBatch(rows);
  assert.ok(batch);
  assert.equal(batch.payerUserId, payer);
  assert.equal(batch.triggerIds.length, 20);
});

test("different payers' events never end up in the same batch", () => {
  const payerA = "payer-a";
  const payerB = "payer-b";
  const aId = randomUUID();
  const bId = randomUUID();
  const rows: PendingTrigger[] = [
    row({
      payerUserId: payerA,
      sourceKind: "member_message",
      minutesAgo: 1,
      id: aId,
    }),
    row({
      payerUserId: payerB,
      sourceKind: "member_message",
      minutesAgo: 1,
      id: bId,
    }),
  ];

  const batch = selectNextBatch(rows);
  assert.ok(batch);
  // Exactly one payer's events, never both mixed into one batch.
  assert.ok(
    (batch.triggerIds.includes(aId) && !batch.triggerIds.includes(bId)) ||
      (batch.triggerIds.includes(bId) && !batch.triggerIds.includes(aId)),
  );
});

test("excludePayers skips a whole group, not just trims it", () => {
  const payerA = "payer-a";
  const payerB = "payer-b";
  const rows: PendingTrigger[] = [
    row({ payerUserId: payerA, sourceKind: "member_message", minutesAgo: 1 }),
    row({ payerUserId: payerB, sourceKind: "worker_report", minutesAgo: 10 }),
  ];

  const batch = selectNextBatch(rows, new Set([payerA]));
  assert.ok(batch);
  assert.equal(batch.payerUserId, payerB);
});

test("no pending rows (or every payer excluded) yields null", () => {
  assert.equal(selectNextBatch([]), null);
  const rows: PendingTrigger[] = [
    row({
      payerUserId: "payer-a",
      sourceKind: "member_message",
      minutesAgo: 1,
    }),
  ];
  assert.equal(selectNextBatch(rows, new Set(["payer-a"])), null);
});

test("routerBatchKey is deterministic and independent of the ids' order", () => {
  const a = randomUUID();
  const b = randomUUID();
  assert.equal(routerBatchKey([a, b]), routerBatchKey([b, a]));
  assert.notEqual(routerBatchKey([a, b]), routerBatchKey([a, randomUUID()]));
});
