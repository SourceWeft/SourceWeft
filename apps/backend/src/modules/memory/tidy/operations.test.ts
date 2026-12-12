import assert from "node:assert/strict";
import { test } from "vitest";
import {
  canApplyTidyToRow,
  parseTidyOperations,
  planTidyOperations,
  TidyParseError,
  type TidyInputMemory,
} from "./operations";

function input(): TidyInputMemory[] {
  return [
    { id: "a", scope: "workspace", content: "Prefers TypeScript" },
    { id: "b", scope: "workspace", content: "Likes typescript" },
    { id: "u1", scope: "user", content: "Answer in English" },
    { id: "u2", scope: "user", content: "Answer in english please" },
  ];
}

test("parseTidyOperations rejects an unparseable answer", () => {
  assert.throws(() => parseTidyOperations({ nope: 1 }), TidyParseError);
});

test("parseTidyOperations keeps updates/removes and drops the ill-formed", () => {
  const ops = parseTidyOperations({
    operations: [
      { op: "update", id: "a", content: "Prefers TypeScript", keptId: "" },
      { op: "update", id: "  ", content: "x", keptId: "" }, // no id
      { op: "remove", id: "b", content: "", keptId: "a" },
      { op: "remove", id: "c", content: "", keptId: "" }, // no keptId
    ],
  });
  assert.deepEqual(ops, [
    { op: "update", id: "a", content: "Prefers TypeScript" },
    { op: "remove", id: "b", keptId: "a" },
  ]);
});

test("a remove names an in-input, same-scope survivor and merges a duplicate away", () => {
  const plan = planTidyOperations(input(), [
    { op: "update", id: "a", content: "Prefers TypeScript and Go" },
    { op: "remove", id: "b", keptId: "a" },
  ]);
  assert.deepEqual(plan.updates, [
    { id: "a", scope: "workspace", content: "Prefers TypeScript and Go" },
  ]);
  assert.deepEqual(plan.removes, [{ id: "b", scope: "workspace", keptId: "a" }]);
  assert.equal(plan.dropped, 0);
});

test("ids and survivors must come from the input", () => {
  const plan = planTidyOperations(input(), [
    { op: "update", id: "ghost", content: "new" },
    { op: "remove", id: "a", keptId: "ghost" },
    { op: "remove", id: "ghost", keptId: "a" },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.deepEqual(plan.removes, []);
  assert.equal(plan.dropped, 3);
});

test("a cross-scope merge is dropped", () => {
  const plan = planTidyOperations(input(), [
    { op: "remove", id: "u2", keptId: "a" }, // user merged into workspace
  ]);
  assert.deepEqual(plan.removes, []);
  assert.equal(plan.dropped, 1);
});

test("a memory cannot be its own survivor", () => {
  const plan = planTidyOperations(input(), [{ op: "remove", id: "a", keptId: "a" }]);
  assert.deepEqual(plan.removes, []);
  assert.equal(plan.dropped, 1);
});

test("a survivor that is also being removed rejects the dependent remove", () => {
  // remove a keeping b, and remove b keeping a: neither may keep something gone.
  const plan = planTidyOperations(input(), [
    { op: "remove", id: "a", keptId: "b" },
    { op: "remove", id: "b", keptId: "a" },
  ]);
  // Both survivors are in the removal set, so both removes are dropped.
  assert.deepEqual(plan.removes, []);
  assert.equal(plan.dropped, 2);
});

test("an update that does not change the normalized content is dropped", () => {
  const plan = planTidyOperations(input(), [
    { op: "update", id: "a", content: "prefers typescript." },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.dropped, 1);
});

test("an update is dropped when it is empty, too long, or a credential", () => {
  const long = "x".repeat(10_000);
  const plan = planTidyOperations(input(), [
    { op: "update", id: "a", content: "   \u0000  " },
    { op: "update", id: "b", content: long },
    { op: "update", id: "u1", content: "api_key=supersecret123" },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.dropped, 3);
});

test("a remove is dropped when its survivor's rewrite was dropped for content", () => {
  // The model wanted to merge b into a by rewriting a, but the rewrite is a
  // credential and is dropped — so the removal of b is dropped too, because the
  // rewrite may have been what carried b's information.
  const plan = planTidyOperations(input(), [
    { op: "update", id: "a", content: "api_key=supersecret123" },
    { op: "remove", id: "b", keptId: "a" },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.deepEqual(plan.removes, []);
  assert.equal(plan.dropped, 2);
});

test("a remove survives a no-change rewrite of its survivor", () => {
  // The rewrite normalizes to what the survivor already says, so the survivor
  // still covers the duplicate: keep the removal.
  const plan = planTidyOperations(input(), [
    { op: "update", id: "a", content: "prefers typescript." },
    { op: "remove", id: "b", keptId: "a" },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.deepEqual(plan.removes, [{ id: "b", scope: "workspace", keptId: "a" }]);
  assert.equal(plan.dropped, 1);
});

test("an id being removed is not also rewritten", () => {
  const plan = planTidyOperations(input(), [
    { op: "update", id: "b", content: "Likes TypeScript a lot" },
    { op: "remove", id: "b", keptId: "a" },
  ]);
  assert.deepEqual(plan.updates, []);
  assert.deepEqual(plan.removes, [{ id: "b", scope: "workspace", keptId: "a" }]);
  assert.equal(plan.dropped, 1);
});

const at = (iso: string) => new Date(iso);

test("canApplyTidyToRow passes only for an unchanged, live, unlocked, non-BYOK row", () => {
  const snapshot = at("2026-01-01T00:00:00Z");
  assert.equal(
    canApplyTidyToRow(snapshot, {
      updatedAt: at("2026-01-01T00:00:00Z"),
      deletedAt: null,
      locked: false,
      fromByok: false,
    }),
    true,
  );
  assert.equal(canApplyTidyToRow(snapshot, null), false);
  assert.equal(
    canApplyTidyToRow(snapshot, {
      updatedAt: at("2026-01-01T00:00:01Z"), // changed since read
      deletedAt: null,
      locked: false,
      fromByok: false,
    }),
    false,
  );
  assert.equal(
    canApplyTidyToRow(snapshot, {
      updatedAt: snapshot,
      deletedAt: at("2026-01-02T00:00:00Z"),
      locked: false,
      fromByok: false,
    }),
    false,
  );
  assert.equal(
    canApplyTidyToRow(snapshot, {
      updatedAt: snapshot,
      deletedAt: null,
      locked: true,
      fromByok: false,
    }),
    false,
  );
  assert.equal(
    canApplyTidyToRow(snapshot, {
      updatedAt: snapshot,
      deletedAt: null,
      locked: false,
      fromByok: true,
    }),
    false,
  );
});
