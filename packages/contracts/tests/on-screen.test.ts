import assert from "node:assert/strict";
import test from "node:test";
import { PAGE_READ_KINDS, onScreenSchema } from "../src/on-screen";

test("parses a viewing reference by id alone", () => {
  const parsed = onScreenSchema.parse({
    viewing: { kind: "artifact", id: "art_1" },
  });
  assert.deepEqual(parsed, { viewing: { kind: "artifact", id: "art_1" } });
});

test("parses a side panel declaring what it can read", () => {
  const parsed = onScreenSchema.parse({
    sidePanel: { version: 1, canRead: ["text", "tabs"] },
  });
  assert.deepEqual(parsed, {
    sidePanel: { version: 1, canRead: ["text", "tabs"] },
  });
});

test("rejects a title or url in sidePanel", () => {
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: [], url: "https://a.b" },
    }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: [], title: "Product Hunt" },
    }).success,
    false,
  );
});

test("rejects an unknown kind", () => {
  assert.equal(
    onScreenSchema.safeParse({
      sidePanel: { version: 1, canRead: ["video"] },
    }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      viewing: { kind: "video", id: "x" },
    }).success,
    false,
  );
});

test("rejects an empty id and an id over 128 characters", () => {
  assert.equal(
    onScreenSchema.safeParse({ viewing: { kind: "artifact", id: "" } }).success,
    false,
  );
  assert.equal(
    onScreenSchema.safeParse({
      viewing: { kind: "artifact", id: "x".repeat(129) },
    }).success,
    false,
  );
});

test("empty object parses: both fields are independent and optional", () => {
  assert.deepEqual(onScreenSchema.parse({}), {});
});

test("PAGE_READ_KINDS lists exactly the five read capabilities", () => {
  assert.deepEqual(PAGE_READ_KINDS, [
    "text",
    "screenshot",
    "pdf",
    "youtube",
    "tabs",
  ]);
});
