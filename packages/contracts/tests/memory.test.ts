import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMemoryRequestSchema,
  MEMORY_LIMITS,
  memoryContentLength,
  setMemoryEnabledRequestSchema,
  updateMemoryRequestSchema,
} from "../src/memory";
import {
  updateUserSettingsRequestSchema,
  userSettingsSchema,
} from "../src/user-settings";

test("memory limits are fixed", () => {
  assert.deepEqual(MEMORY_LIMITS, {
    contentMaxChars: 500,
    user: { maxItems: 20, maxTotalChars: 1500 },
    workspace: { maxItems: 50, maxTotalChars: 4000 },
  });
});

test("memory content is capped at the limit", () => {
  assert.equal(
    createMemoryRequestSchema.safeParse({
      content: "x".repeat(500),
      scope: "user",
    }).success,
    true,
  );
  assert.equal(
    createMemoryRequestSchema.safeParse({
      content: "x".repeat(501),
      scope: "user",
    }).success,
    false,
  );
  assert.equal(
    updateMemoryRequestSchema.safeParse({ content: "x".repeat(501) }).success,
    false,
  );
});

test("the content cap counts code points, not UTF-16 units", () => {
  assert.equal(memoryContentLength("a\u{1F600}b"), 3);
  // 500 astral code points are 1000 UTF-16 units: the cap is on code points, so
  // this fits, where a `.max(500)` on `.length` would have rejected it.
  const fiveHundredAstral = "\u{1F600}".repeat(500);
  assert.equal(fiveHundredAstral.length, 1000);
  assert.equal(
    createMemoryRequestSchema.safeParse({
      content: fiveHundredAstral,
      scope: "user",
    }).success,
    true,
  );
  // 501 code points is over the cap, astral or not.
  assert.equal(
    createMemoryRequestSchema.safeParse({
      content: "\u{1F600}".repeat(501),
      scope: "user",
    }).success,
    false,
  );
});

test("a memory update must change content or scope", () => {
  assert.equal(updateMemoryRequestSchema.safeParse({}).success, false);
  assert.equal(
    updateMemoryRequestSchema.safeParse({ scope: "workspace" }).success,
    true,
  );
  assert.equal(
    updateMemoryRequestSchema.safeParse({ content: "Prefers metric units" })
      .success,
    true,
  );
});

test("memory settings default on and can be updated alone", () => {
  assert.deepEqual(userSettingsSchema.parse({}).memory, {
    enabled: true,
    autoExtract: true,
  });
  assert.equal(
    updateUserSettingsRequestSchema.safeParse({ memory: { enabled: false } })
      .success,
    true,
  );
  assert.equal(
    updateUserSettingsRequestSchema.safeParse({
      memory: { autoExtract: false },
    }).success,
    true,
  );
  assert.equal(
    updateUserSettingsRequestSchema.safeParse({ memory: {} }).success,
    false,
  );
});

test("a memory switch body is exactly one boolean", () => {
  assert.equal(
    setMemoryEnabledRequestSchema.safeParse({ enabled: false }).success,
    true,
  );
  for (const body of [{}, { enabled: "false" }, { enabled: true, x: 1 }]) {
    assert.equal(setMemoryEnabledRequestSchema.safeParse(body).success, false);
  }
});
