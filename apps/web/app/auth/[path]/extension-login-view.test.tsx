// @vitest-environment jsdom

import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { flush, mount, unmountAll } from "@/test/react";

const getSession = vi.fn();
vi.mock("../../../lib/auth-client", () => ({
  authClient: { getSession: (...args: unknown[]) => getSession(...args) },
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { ExtensionLoginView } from "./extension-login-view";

const originalLocation = window.location;
const replace = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  getSession.mockReset();
  replace.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      origin: "https://web.example",
      search: "?redirectTo=%2Fdashboard%2Fchat",
      replace,
    },
  });
});

afterEach(async () => {
  await unmountAll();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ExtensionLoginView", () => {
  it("signs in through a tab and follows the session once it appears", async () => {
    getSession.mockResolvedValue({ data: null });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await mount(createElement(ExtensionLoginView, { path: "sign-in" }));
    await flush();

    document.querySelector("button")?.click();
    expect(open).toHaveBeenCalledWith(
      "https://web.example/auth/sign-in?redirectTo=%2Fdashboard%2Fchat",
      "_blank",
      "noopener,noreferrer",
    );
    expect(replace).not.toHaveBeenCalled();

    getSession.mockResolvedValue({ data: { user: { id: "u1" } } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(replace).toHaveBeenCalledWith("/dashboard/chat");
  });
});
