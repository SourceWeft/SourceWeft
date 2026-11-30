import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "./proxy";

const visit = (path: string) =>
  proxy(new NextRequest(`https://web.example${path}`));
const to = (value: string) => `redirectTo=${encodeURIComponent(value)}`;

describe("redirectTo guard", () => {
  // The sign-in views read `redirectTo` themselves, without checking it.
  it.each([
    "https://elsewhere.example/x",
    "//elsewhere.example",
    "/\t/elsewhere.example",
    "  https://elsewhere.example",
  ])("drops %j before the page can read it", (value) => {
    const response = visit(`/auth/sign-in?a=1&${to(value)}`);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://web.example/auth/sign-in?a=1",
    );
  });

  it("leaves a path on this origin, and an empty value, alone", () => {
    for (const value of ["/dashboard/chat?threadId=1", " /dashboard ", ""]) {
      const response = visit(`/auth/sign-in?${to(value)}`);
      expect(response.headers.get("location")).toBeNull();
    }
  });
});
