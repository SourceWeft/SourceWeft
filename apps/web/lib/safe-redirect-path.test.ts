import { describe, expect, it } from "vitest";

import { isSafeRedirectPath, safeRedirectPath } from "./safe-redirect-path";

const OFF_SITE = [
  "https://elsewhere.example",
  "//elsewhere.example",
  "/\\elsewhere.example",
  // The URL parser drops tabs and newlines, which turns these into "//host".
  "/\t/elsewhere.example",
  "/\n/elsewhere.example",
  "/\r/elsewhere.example",
  "javascript:alert(1)",
  "dashboard",
  " /dashboard",
];

describe("safeRedirectPath", () => {
  it.each(OFF_SITE)("refuses %j", (value) => {
    expect(isSafeRedirectPath(value)).toBe(false);
    expect(safeRedirectPath(value)).toBe("/dashboard");
  });

  it.each([
    "/dashboard",
    "/dashboard/chat?threadId=1#top",
    "/guest-invite?token=a%2Fb",
  ])("keeps %j", (value) => {
    expect(safeRedirectPath(value)).toBe(value);
  });

  it("falls back to the dashboard without a value", () => {
    expect(safeRedirectPath(null)).toBe("/dashboard");
    expect(safeRedirectPath("")).toBe("/dashboard");
  });
});
