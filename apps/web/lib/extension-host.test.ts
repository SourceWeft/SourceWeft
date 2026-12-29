// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  announceReadyToExtension,
  extensionParentOrigin,
  isExtensionFrame,
  leaveForExternalPage,
  scriptCookieSameSite,
} from "./extension-host";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function framedBy(...ancestors: string[]) {
  const parent = { postMessage: vi.fn() };
  const win = {
    parent,
    location: { ancestorOrigins: ancestors },
  } as unknown as Window;
  return { win, parent };
}

function setAncestors(ancestors: string[] | undefined) {
  Object.defineProperty(window.location, "ancestorOrigins", {
    configurable: true,
    value: ancestors,
  });
}

afterEach(() => {
  setAncestors(undefined);
  vi.restoreAllMocks();
});

describe("isExtensionFrame", () => {
  it("is true under an extension, including from a nested app frame", () => {
    expect(isExtensionFrame(framedBy(EXTENSION).win)).toBe(true);
    expect(
      isExtensionFrame(framedBy("https://web.example", EXTENSION).win),
    ).toBe(true);
  });

  it("is false in a tab, in the app's own sheet, and without the API", () => {
    expect(isExtensionFrame(framedBy().win)).toBe(false);
    expect(isExtensionFrame(framedBy("https://web.example").win)).toBe(false);
    expect(isExtensionFrame({ location: {} } as Window)).toBe(false);
  });
});

describe("announceReadyToExtension", () => {
  it("posts to the extension's own origin only", () => {
    const { win, parent } = framedBy(EXTENSION);
    announceReadyToExtension(win, EXTENSION);
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: "sourceweft:ready", version: 1 },
      EXTENSION,
    );
  });

  it("stays quiet in a nested frame or an ordinary tab", () => {
    for (const ancestors of [[], ["https://web.example", EXTENSION]]) {
      const { win, parent } = framedBy(...ancestors);
      announceReadyToExtension(win, EXTENSION);
      expect(parent.postMessage).not.toHaveBeenCalled();
    }
  });
});

describe("in the side panel", () => {
  it("opens external pages in a tab and writes cross-site cookies", () => {
    setAncestors([EXTENSION]);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    leaveForExternalPage("https://provider.example/consent");
    expect(open).toHaveBeenCalledWith(
      "https://provider.example/consent",
      "_blank",
      "noopener,noreferrer",
    );
    expect(scriptCookieSameSite()).toBe("samesite=none; secure");
  });

  it("keeps lax cookies elsewhere", () => {
    expect(scriptCookieSameSite()).toBe("samesite=lax");
  });
});

describe("who may push captures", () => {
  it("is only the configured extension that frames this document directly", () => {
    expect(extensionParentOrigin(framedBy(EXTENSION).win, EXTENSION)).toBe(
      EXTENSION,
    );
    for (const ancestors of [[], ["https://web.example", EXTENSION]]) {
      expect(
        extensionParentOrigin(framedBy(...ancestors).win, EXTENSION),
      ).toBeNull();
    }
  });

  it("is nobody for another extension, or with none configured", () => {
    const other = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";
    expect(extensionParentOrigin(framedBy(other).win, EXTENSION)).toBeNull();
    expect(extensionParentOrigin(framedBy(EXTENSION).win, null)).toBeNull();
    expect(
      extensionParentOrigin(framedBy(`${EXTENSION}x`).win, EXTENSION),
    ).toBeNull();
  });

  it("reads the configured extension from the page's runtime config", () => {
    const { win, parent } = framedBy(EXTENSION);
    expect(extensionParentOrigin(win)).toBeNull();
    announceReadyToExtension(win);
    expect(parent.postMessage).not.toHaveBeenCalled();

    window.__SOURCEWEFT_CONFIG__ = {
      analytics: {},
      apiBaseUrl: "",
      webBaseUrl: "",
      googleOneTapEnabled: false,
      googleOneTapClientId: "",
      googleOneTapFedCmEnabled: false,
      extensionOrigin: EXTENSION,
    };
    try {
      expect(extensionParentOrigin(win)).toBe(EXTENSION);
    } finally {
      delete window.__SOURCEWEFT_CONFIG__;
    }
  });
});
