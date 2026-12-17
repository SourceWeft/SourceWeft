// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { onScreenForSend, setPageReadKinds } from "./on-screen";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function setAncestors(ancestors: string[] | undefined) {
  Object.defineProperty(window.location, "ancestorOrigins", {
    configurable: true,
    value: ancestors,
  });
}

afterEach(() => {
  setAncestors(undefined);
  setPageReadKinds(null);
});

describe("what is open in preview", () => {
  it("sends the kind and id of each preview", () => {
    for (const [input, kind] of [
      [{ artifactId: "x1" }, "artifact"],
      [{ sourceId: "x1" }, "source"],
      [{ workfileId: "x1" }, "workfile"],
      [{ citationChunkId: "x1" }, "citation"],
    ] as const) {
      expect(onScreenForSend({ ...input, panelVisible: true })).toEqual({
        viewing: { kind, id: "x1" },
      });
    }
  });

  it("sends nothing when nothing is open", () => {
    expect(onScreenForSend({ panelVisible: true })).toBeUndefined();
    expect(
      onScreenForSend({ artifactId: null, sourceId: null, panelVisible: true }),
    ).toBeUndefined();
  });

  it("omits a preview whose panel is hidden", () => {
    expect(
      onScreenForSend({ artifactId: "a1", panelVisible: false }),
    ).toBeUndefined();
  });

  it("names the dialog, which covers the artifact panel", () => {
    expect(
      onScreenForSend({
        artifactId: "a1",
        sourceId: "s1",
        panelVisible: true,
      }),
    ).toEqual({ viewing: { kind: "source", id: "s1" } });
  });

  it("leaves out an id the contract refuses, and does not name what is under it", () => {
    for (const id of ["x".repeat(129), "", "  "]) {
      expect(
        onScreenForSend({
          artifactId: "a1",
          citationChunkId: id,
          panelVisible: true,
        }),
      ).toBeUndefined();
    }
  });
});

describe("the extension's side panel", () => {
  it("sends canRead [] inside an extension that announces nothing", () => {
    setAncestors([EXTENSION]);
    expect(onScreenForSend({ panelVisible: false })).toEqual({
      sidePanel: { version: 1, canRead: [] },
    });
  });

  it("sends what the extension announced, beside the preview", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text", "pdf"]);
    expect(onScreenForSend({ artifactId: "a1", panelVisible: true })).toEqual({
      viewing: { kind: "artifact", id: "a1" },
      sidePanel: { version: 1, canRead: ["text", "pdf"] },
    });
  });

  it("keeps the side panel when the preview's id is refused", () => {
    setAncestors([EXTENSION]);
    expect(
      onScreenForSend({ artifactId: "x".repeat(129), panelVisible: true }),
    ).toEqual({ sidePanel: { version: 1, canRead: [] } });
  });

  it("sends no sidePanel outside the extension", () => {
    setPageReadKinds(["text"]);
    expect(onScreenForSend({ panelVisible: false })).toBeUndefined();
    setAncestors(["https://web.example"]);
    expect(onScreenForSend({ panelVisible: false })).toBeUndefined();
  });
});
