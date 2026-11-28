import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOKSTACK_ERROR_MESSAGES,
  BookstackError,
  isBookstackError,
  type BookstackErrorCode,
} from "../src/errors";

const TABLE: Record<BookstackErrorCode, number> = {
  SITE_URL_INVALID: 400,
  SITE_UNREACHABLE: 502,
  NOT_A_BOOKSTACK_SITE: 422,
  BAD_CREDENTIALS: 401,
  NO_API_ACCESS: 403,
  BLOCKED_ENDPOINT: 422,
  LINK_INVALID: 502,
  RATE_LIMITED: 429,
  BAD_RESPONSE: 502,
  TOO_LARGE: 422,
  CONFIG_INVALID: 400,
};

test("each code maps to its fixed status and message", () => {
  for (const [code, status] of Object.entries(TABLE)) {
    const error = new BookstackError(code as BookstackErrorCode);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(error.name, "BookstackError");
    assert.ok(error instanceof Error);
    assert.equal(
      error.message,
      BOOKSTACK_ERROR_MESSAGES[code as BookstackErrorCode],
    );
    assert.ok(error.message.length > 0);
  }
});

test("the message record has exactly the codes in the table", () => {
  assert.deepEqual(
    Object.keys(BOOKSTACK_ERROR_MESSAGES).sort(),
    Object.keys(TABLE).sort(),
  );
});

test("messages are fixed, distinct, and carry no URL, digit or cause", () => {
  const seen = new Set<string>();
  for (const code of Object.keys(TABLE)) {
    const error = new BookstackError(code as BookstackErrorCode);
    assert.ok(!/http/i.test(error.message), `${code} mentions http`);
    assert.ok(!/\d/.test(error.message), `${code} contains a digit`);
    assert.equal(error.cause, undefined);
    assert.ok(!("cause" in error), `${code} has a cause property`);
    seen.add(error.message);
  }
  assert.equal(seen.size, Object.keys(TABLE).length);
});

test("isBookstackError narrows only BookstackError instances", () => {
  assert.ok(isBookstackError(new BookstackError("BAD_RESPONSE")));
  assert.ok(!isBookstackError(new Error("x")));
  assert.ok(!isBookstackError(null));
  assert.ok(!isBookstackError({ code: "BAD_RESPONSE", status: 502 }));
});
