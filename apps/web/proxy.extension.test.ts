import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { proxy } from "./proxy";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const framing = (path: string) =>
  proxy(new NextRequest(`https://web.example${path}`)).headers.get(
    "content-security-policy",
  );

afterEach(() => vi.unstubAllEnvs());

describe("extension framing", () => {
  it("allows only the configured extension, on app and marketing pages", () => {
    vi.stubEnv("AUTH_EXTENSION_ID", ID);
    for (const path of ["/dashboard", "/auth/sign-in", "/"])
      expect(framing(path)).toBe(
        `frame-ancestors 'self' chrome-extension://${ID}`,
      );
  });

  it("leaves the build-time policy alone when no extension is configured", () => {
    vi.stubEnv("AUTH_EXTENSION_ID", "");
    expect(framing("/dashboard")).toBeNull();
  });
});
