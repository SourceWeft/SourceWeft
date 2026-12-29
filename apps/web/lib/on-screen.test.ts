// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  noteRunSentHere,
  onScreenForSend,
  pinForRun,
  receivePageReadResult,
  receivePageTitle,
  requestPageRead,
  resetPageReadStateForTests,
  runsSentHere,
  setPageReadHost,
  setPageReadKinds,
} from "./on-screen";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function setAncestors(ancestors: string[] | undefined) {
  Object.defineProperty(window.location, "ancestorOrigins", {
    configurable: true,
    value: ancestors,
  });
}

afterEach(() => {
  setAncestors(undefined);
  resetPageReadStateForTests();
  vi.useRealTimers();
});

function fakeHost() {
  const pins: string[] = [];
  const reads: Array<{ id: string; pinId: string; want: string }> = [];
  setPageReadHost({
    pin: (pinId) => pins.push(pinId),
    read: (message) => reads.push(message),
  });
  return { pins, reads };
}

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

describe("the title of the page beside the panel", () => {
  const title = (value: unknown) => ({
    type: "sourceweft:page-title",
    version: 1,
    title: value,
  });

  it("sends the latest title the extension gave as sidePanel.page", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text"]);
    fakeHost();
    receivePageTitle(title("First page"));
    receivePageTitle(title("Rust ownership explained"));
    expect(onScreenForSend({ panelVisible: false })).toEqual({
      sidePanel: {
        version: 1,
        canRead: ["text"],
        page: { title: "Rust ownership explained" },
      },
    });
  });

  it("sends no page once the extension says there is no title", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text"]);
    fakeHost();
    receivePageTitle(title("A page"));
    receivePageTitle(title(null));
    expect(onScreenForSend({ panelVisible: false })).toEqual({
      sidePanel: { version: 1, canRead: ["text"] },
    });
  });

  it("ignores a message that is not a valid title, and keeps the last one", () => {
    setAncestors([EXTENSION]);
    receivePageTitle(title("Kept"));
    for (const bad of [
      title(""),
      title("x".repeat(201)),
      { ...title("A"), url: "https://a.b" },
      { ...title("A"), version: 2 },
      "Kept?",
      null,
    ]) {
      receivePageTitle(bad);
    }
    expect(onScreenForSend({ panelVisible: false })).toEqual({
      sidePanel: { version: 1, canRead: [], page: { title: "Kept" } },
    });
  });

  it("never sends a title outside the extension", () => {
    receivePageTitle(title("A page"));
    expect(onScreenForSend({ panelVisible: false })).toBeUndefined();
    expect(onScreenForSend({ artifactId: "a1", panelVisible: true })).toEqual({
      viewing: { kind: "artifact", id: "a1" },
    });
  });
});

describe("what the extension says it can read", () => {
  it("drops kinds this build does not know", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text", "hologram", "text", 7]);
    expect(onScreenForSend({ panelVisible: false })).toEqual({
      sidePanel: { version: 1, canRead: ["text"] },
    });
  });
});

describe("pinning the page when send is pressed", () => {
  it("pins the page and remembers it for the run the send starts", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text"]);
    const { pins } = fakeHost();
    const onScreen = onScreenForSend({ panelVisible: false });
    expect(pins).toHaveLength(1);
    expect(runsSentHere().has("run-1")).toBe(false);
    noteRunSentHere("run-1", { onScreen });
    expect(runsSentHere().has("run-1")).toBe(true);
    expect(pinForRun("run-1")).toBe(pins[0]);
  });

  it("keeps the pin when the run is resumed from this page", () => {
    setAncestors([EXTENSION]);
    setPageReadKinds(["text"]);
    const { pins } = fakeHost();
    noteRunSentHere("run-1", {
      onScreen: onScreenForSend({ panelVisible: false }),
    });
    noteRunSentHere("run-2", { resumedRunKey: "run-1" });
    expect(pinForRun("run-2")).toBe(pins[0]);
  });

  it("sends nothing new to an extension that announced nothing (0.2.2)", () => {
    setAncestors([EXTENSION]);
    const onScreen = onScreenForSend({ panelVisible: false });
    noteRunSentHere("run-1", { onScreen });
    expect(runsSentHere().size).toBe(0);
  });

  it("does not count a run whose send was not pinned here", () => {
    noteRunSentHere("run-1", {
      onScreen: { viewing: { kind: "artifact", id: "a" } },
    });
    noteRunSentHere("run-2", { resumedRunKey: "run-x" });
    expect(runsSentHere().size).toBe(0);
  });
});

describe("asking the extension to read", () => {
  it("resolves with the answer to its own request", async () => {
    const { reads } = fakeHost();
    const answer = requestPageRead({ pinId: "pin-1", want: "text" });
    expect(reads).toEqual([
      { id: expect.any(String), pinId: "pin-1", want: "text" },
    ]);
    receivePageReadResult({
      type: "sourceweft:page-read-result",
      version: 1,
      id: reads[0]!.id,
      status: "declined",
    });
    await expect(answer).resolves.toMatchObject({ status: "declined" });
  });

  it("ignores a stale result for another request id", async () => {
    vi.useFakeTimers();
    const { reads } = fakeHost();
    const answer = requestPageRead({
      pinId: "pin-1",
      want: "text",
      timeoutMs: 1000,
    });
    receivePageReadResult({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "someone-else",
      status: "declined",
    });
    expect(reads).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    await expect(answer).resolves.toBeNull();
  });

  it("gives up without an answer, and has no host to ask outside the panel", async () => {
    vi.useFakeTimers();
    fakeHost();
    const answer = requestPageRead({
      pinId: "pin-1",
      want: "text",
      timeoutMs: 50,
    });
    vi.advanceTimersByTime(50);
    await expect(answer).resolves.toBeNull();
    setPageReadHost(null);
    await expect(
      requestPageRead({ pinId: "pin-1", want: "text" }),
    ).resolves.toBeNull();
  });
});
