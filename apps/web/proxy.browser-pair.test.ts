import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { config, proxy } from "./proxy";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const framing = (path: string) =>
  proxy(new NextRequest(`https://web.example${path}`)).headers.get(
    "content-security-policy",
  );

afterEach(() => vi.unstubAllEnvs());

describe("the browser pairing page cannot be framed", () => {
  const pairing = [
    "/browser-pair",
    "/browser-pair?challenge=a&state=b&name=c",
    "/browser-pair/",
    "/en/browser-pair",
    "/zh-CN/browser-pair",
    "/zh-TW/browser-pair?state=b",
  ];

  it.each([ID, ""])("with the extension id '%s'", (id) => {
    vi.stubEnv("AUTH_EXTENSION_ID", id);
    for (const path of pairing)
      expect(framing(path), path).toBe("frame-ancestors 'none'");
  });

  it("is covered by the proxy matcher", () => {
    expect(new RegExp(`^${config.matcher[0]}$`).test("/browser-pair")).toBe(
      true,
    );
  });

  it("leaves other pages as they were", () => {
    vi.stubEnv("AUTH_EXTENSION_ID", ID);
    for (const path of [
      "/dashboard",
      "/auth/sign-in?redirectTo=%2Fbrowser-pair",
      "/browser-pairing",
      "/dashboard/browser-pair",
    ])
      expect(framing(path), path).toBe(
        `frame-ancestors 'self' chrome-extension://${ID}`,
      );
    vi.stubEnv("AUTH_EXTENSION_ID", "");
    expect(framing("/dashboard")).toBeNull();
  });
});
