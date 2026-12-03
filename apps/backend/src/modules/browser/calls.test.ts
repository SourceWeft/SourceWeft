import { expect, test } from "vitest";
import { statusForBrowserResult } from "./calls";

/**
 * `ok` decides the terminal status. A successful frame is `succeeded` whatever
 * errorCode it carries; a failed frame with no code is `OUTCOME_UNKNOWN`;
 * `CANCELLED` and `OUTCOME_UNKNOWN` get their own statuses, every other code is
 * a plain `failed`.
 */

test("ok:true is succeeded, and any errorCode on it is ignored", () => {
  expect(statusForBrowserResult({ ok: true })).toEqual({
    status: "succeeded",
    errorCode: null,
  });
  expect(statusForBrowserResult({ ok: true, errorCode: "SITE_BLOCKED" })).toEqual(
    { status: "succeeded", errorCode: null },
  );
});

test("ok:false with no code is outcome_unknown", () => {
  expect(statusForBrowserResult({ ok: false })).toEqual({
    status: "outcome_unknown",
    errorCode: "OUTCOME_UNKNOWN",
  });
});

test("CANCELLED and OUTCOME_UNKNOWN map to their own statuses", () => {
  expect(statusForBrowserResult({ ok: false, errorCode: "CANCELLED" })).toEqual({
    status: "cancelled",
    errorCode: "CANCELLED",
  });
  expect(
    statusForBrowserResult({ ok: false, errorCode: "OUTCOME_UNKNOWN" }),
  ).toEqual({ status: "outcome_unknown", errorCode: "OUTCOME_UNKNOWN" });
});

test("every other code is a plain failed", () => {
  for (const errorCode of [
    "NOT_ALLOWED",
    "SITE_BLOCKED",
    "STALE_REF",
    "RESTRICTED_PAGE",
    "STOPPED_BY_USER",
    "HANDOFF_REQUIRED",
    "TIMEOUT",
    "PERMISSION_TIMEOUT",
  ] as const) {
    expect(statusForBrowserResult({ ok: false, errorCode })).toEqual({
      status: "failed",
      errorCode,
    });
  }
});
