import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMemoryRequestSchema,
  MEMORY_LIMITS,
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
