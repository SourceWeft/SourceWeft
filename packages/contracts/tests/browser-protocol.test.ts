import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_ACTIONS,
  BROWSER_ERROR_CODES,
  browserActionArgsSchemas,
  browserClientFrameSchema,
  browserServerFrameSchema,
} from "../src/browser";

const parses = (
  schema: { safeParse(value: unknown): { success: boolean } },
  value: unknown,
) => schema.safeParse(value).success;

test("客户端帧按 type 解析、缺字段被拒", () => {
  for (const frame of [
    { type: "hello", token: "secret" },
    { type: "heartbeat" },
    { type: "accepted", id: "run:call" },
    { type: "result", id: "run:call", ok: true, result: { moved: true } },
    { type: "result", id: "run:call", ok: false, errorCode: "TIMEOUT" },
  ]) {
    assert.deepEqual(browserClientFrameSchema.parse(frame), frame);
  }
  for (const frame of [
    { type: "hello" },
    { type: "hello", token: "" },
    { type: "accepted" },
    { type: "result", id: "run:call" },
    { type: "result", ok: true },
    { type: "call", id: "run:call" },
    {},
  ]) {
    assert.equal(parses(browserClientFrameSchema, frame), false);
  }
});

test("服务端帧按 type 解析、缺字段被拒", () => {
  const call = {
    type: "call",
    id: "run:call",
    threadId: "thread",
    action: "read",
    args: { tabId: 1, page: 1 },
    deadline: 1_780_000_000_000,
  };
  for (const frame of [
    { type: "connected", deviceId: "device", userId: "user" },
    { type: "heartbeat" },
    call,
    { type: "cancel", id: "run:call" },
    { type: "run_end", threadId: "thread" },
  ]) {
    assert.deepEqual(browserServerFrameSchema.parse(frame), frame);
  }
  for (const frame of [
    { type: "connected", deviceId: "device" },
    { ...call, deadline: undefined },
    { ...call, threadId: undefined },
    { type: "cancel" },
    { type: "run_end" },
  ]) {
    assert.equal(parses(browserServerFrameSchema, frame), false);
  }
});

test("未知 action 被拒", () => {
  assert.deepEqual(
    [...BROWSER_ACTIONS],
    ["tabs", "navigate", "read", "scroll", "wait", "screenshot", "handoff"],
  );
  assert.deepEqual(
    Object.keys(browserActionArgsSchemas).sort(),
    [...BROWSER_ACTIONS].sort(),
  );
  assert.equal(
    parses(browserServerFrameSchema, {
      type: "call",
      id: "run:call",
      threadId: "thread",
      action: "click",
      args: {},
      deadline: 1,
    }),
    false,
  );
});

test("navigate 只接受 http(s)", () => {
  const { navigate } = browserActionArgsSchemas;
  assert.equal(parses(navigate, { url: "https://example.com/a?b=1" }), true);
  assert.equal(
    parses(navigate, { tabId: 3, url: "http://localhost:3000" }),
    true,
  );
  assert.equal(parses(navigate, { tabId: 3, direction: "back" }), true);
  assert.equal(parses(navigate, { direction: "forward" }), true);
  for (const url of [
    "file:///etc/passwd",
    "chrome://settings",
    "javascript:alert(1)",
    "data:text/html,hi",
    "example.com",
  ]) {
    assert.equal(parses(navigate, { url }), false, url);
  }
  assert.equal(parses(navigate, {}), false);
  assert.equal(parses(navigate, { direction: "up" }), false);
  assert.equal(
    parses(navigate, { url: "https://example.com", direction: "back" }),
    false,
  );
});

test("每个 action 的参数按约定校验", () => {
  const args = browserActionArgsSchemas;
  assert.equal(parses(args.tabs, {}), true);
  assert.equal(parses(args.read, { tabId: 1, page: 1 }), true);
  assert.equal(parses(args.read, { tabId: 1, page: 0 }), false);
  assert.equal(parses(args.read, { tabId: 1 }), false);
  assert.equal(parses(args.scroll, { tabId: 1, direction: "down" }), true);
  assert.equal(
    parses(args.scroll, { tabId: 1, ref: "e3", direction: "up" }),
    true,
  );
  assert.equal(parses(args.scroll, { tabId: 1, direction: "left" }), false);
  assert.equal(parses(args.wait, { tabId: 1 }), true);
  assert.equal(parses(args.wait, { tabId: 1, ms: 10_000 }), true);
  assert.equal(parses(args.wait, { tabId: 1, ms: 10_001 }), false);
  assert.equal(parses(args.screenshot, { tabId: 1 }), true);
  assert.equal(parses(args.screenshot, {}), false);
  assert.equal(parses(args.handoff, { tabId: 1, reason: "sign in" }), true);
  assert.equal(parses(args.handoff, { tabId: 1 }), false);
});

test("result 的 errorCode 限于枚举", () => {
  assert.deepEqual(
    [...BROWSER_ERROR_CODES],
    [
      "BROWSER_OFFLINE",
      "NOT_ALLOWED",
      "PERMISSION_TIMEOUT",
      "SITE_BLOCKED",
      "STALE_REF",
      "RESTRICTED_PAGE",
      "STOPPED_BY_USER",
      "HANDOFF_REQUIRED",
      "TIMEOUT",
      "CANCELLED",
      "RESULT_UNAVAILABLE",
      "OUTCOME_UNKNOWN",
    ],
  );
  const result = { type: "result", id: "run:call", ok: false };
  for (const errorCode of BROWSER_ERROR_CODES) {
    assert.equal(
      parses(browserClientFrameSchema, { ...result, errorCode }),
      true,
    );
  }
  assert.equal(
    parses(browserClientFrameSchema, { ...result, errorCode: "BOOM" }),
    false,
  );
});
