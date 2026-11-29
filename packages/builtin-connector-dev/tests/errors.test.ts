import assert from "node:assert/strict";
import test from "node:test";
import {
  DEV_ERROR_MESSAGES,
  DevError,
  isDevError,
  type DevErrorCode,
} from "../src/errors";

const TABLE: Record<DevErrorCode, number> = {
  NOT_FOUND: 422,
  SITE_UNREACHABLE: 502,
  BAD_CREDENTIALS: 401,
  BLOCKED_ENDPOINT: 422,
  LINK_INVALID: 502,
  RATE_LIMITED: 429,
  BAD_RESPONSE: 502,
  TOO_LARGE: 422,
  CONFIG_INVALID: 400,
};

test("each code maps to its fixed status and message", () => {
  for (const [code, status] of Object.entries(TABLE)) {
    const error = new DevError(code as DevErrorCode);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(error.name, "DevError");
    assert.ok(error instanceof Error);
    assert.equal(error.message, DEV_ERROR_MESSAGES[code as DevErrorCode]);
    assert.ok(error.message.length > 0);
  }
});

test("the message record has exactly the codes in the table", () => {
  assert.deepEqual(
    Object.keys(DEV_ERROR_MESSAGES).sort(),
    Object.keys(TABLE).sort(),
  );
});

test("messages are fixed, distinct, and carry no URL, digit or cause", () => {
  const seen = new Set<string>();
  for (const code of Object.keys(TABLE)) {
    const error = new DevError(code as DevErrorCode);
    assert.ok(!/http/i.test(error.message), `${code} mentions http`);
    assert.ok(!/\d/.test(error.message), `${code} contains a digit`);
    assert.equal(error.cause, undefined);
    assert.ok(!("cause" in error), `${code} has a cause property`);
    seen.add(error.message);
  }
  assert.equal(seen.size, Object.keys(TABLE).length);
});

test("isDevError narrows only DevError instances", () => {
  assert.ok(isDevError(new DevError("BAD_RESPONSE")));
  assert.ok(!isDevError(new Error("x")));
  assert.ok(!isDevError(null));
  assert.ok(!isDevError({ code: "BAD_RESPONSE", status: 502 }));
});
