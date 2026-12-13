import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_CONNECT,
  BROWSER_STATE,
  browserStateMessageSchema,
} from "../src/extension-capture";

const valid = {
  type: BROWSER_STATE,
  version: 1,
  paired: true,
  access: true,
  deviceId: "device-1",
  connecting: false,
  failed: false,
} as const;

test("the panel's browser state parses", () => {
  assert.deepEqual(browserStateMessageSchema.parse(valid), valid);
  const unpaired = { ...valid, paired: false, deviceId: null };
  assert.deepEqual(browserStateMessageSchema.parse(unpaired), unpaired);
  assert.equal(
    browserStateMessageSchema.safeParse({ ...valid, failed: true }).success,
    true,
  );
});

test("a malformed or extended browser state is refused", () => {
  for (const bad of [
    { ...valid, version: 2 },
    { ...valid, type: BROWSER_CONNECT },
    { ...valid, paired: "yes" },
    { ...valid, deviceId: "" },
    { ...valid, deviceId: "x".repeat(101) },
    { ...valid, failed: "yes" },
    // Nothing secret ever travels: an extra field is not taken.
    { ...valid, token: "secret" },
  ])
    assert.equal(browserStateMessageSchema.safeParse(bad).success, false);
});

test("a paired state names its device; an unpaired one names none", () => {
  assert.equal(
    browserStateMessageSchema.safeParse({ ...valid, deviceId: null }).success,
    false,
  );
  assert.equal(
    browserStateMessageSchema.safeParse({ ...valid, paired: false }).success,
    false,
  );
});
