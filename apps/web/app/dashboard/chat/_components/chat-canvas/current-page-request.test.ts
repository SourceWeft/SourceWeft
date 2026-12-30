import { describe, expect, it, vi } from "vitest";
import {
  currentPageResume,
  readCurrentPage,
  shouldReadAutomatically,
  skipCurrentPage,
  type CurrentPageItem,
} from "./current-page-request";

function item(overrides: Partial<CurrentPageItem> = {}): CurrentPageItem {
  return {
    request: {
      type: "current_page_request",
      schemaVersion: 1,
      id: "page:int-1:call-1",
      toolCallId: "call-1",
      interruptId: "int-1",
      want: "text",
      reason: "To see the list",
    },
    assistantMessageId: "assistant-1",
    threadRunId: "run-db-1",
    runKey: "run-1",
    toolCall: {
      id: "call-1",
      tool: "read_current_page",
      input: { want: "text", reason: "To see the list" },
      output: null,
      latencyMs: 0,
      status: "approval_requested",
      error: null,
    },
    ...overrides,
  };
}

const page = {
  kind: "page" as const,
  url: "https://www.producthunt.com/",
  title: "Product Hunt",
  text: "Today's products",
  truncated: false,
};

function httpError(status: number, code: string) {
  // The shape the SDK's HttpClientError has.
  return Object.assign(new Error(code), { status, code });
}

describe("who reads the page automatically", () => {
  it("reads automatically only where the turn was sent", () => {
    const base = {
      item: item(),
      handled: new Set<string>(),
      canRead: ["text"] as const,
    };
    expect(
      shouldReadAutomatically({ ...base, sentHere: new Set(["run-1"]) }),
    ).toBe(true);
    expect(
      shouldReadAutomatically({ ...base, sentHere: new Set(["run-2"]) }),
    ).toBe(false);
    expect(
      shouldReadAutomatically({
        ...base,
        item: item({ runKey: null }),
        sentHere: new Set(["run-1"]),
      }),
    ).toBe(false);
  });

  it("a reload offers the card instead", () => {
    // Nothing started here survives a reload: the set starts empty.
    expect(
      shouldReadAutomatically({
        item: item(),
        sentHere: new Set(),
        handled: new Set(),
        canRead: ["text"],
      }),
    ).toBe(false);
  });

  it("reads a request only once", () => {
    expect(
      shouldReadAutomatically({
        item: item(),
        sentHere: new Set(["run-1"]),
        handled: new Set(["call-1"]),
        canRead: ["text"],
      }),
    ).toBe(false);
  });

  it("does not read what the side panel cannot read", () => {
    for (const canRead of [[], ["screenshot"]] as const) {
      expect(
        shouldReadAutomatically({
          item: item(),
          sentHere: new Set(["run-1"]),
          handled: new Set(),
          canRead,
        }),
      ).toBe(false);
    }
  });
});

describe("answering a request", () => {
  it("skip resumes as declined", () => {
    expect(skipCurrentPage(item())).toEqual({
      decisions: [],
      currentPage: { status: "declined", interruptId: "int-1" },
    });
  });

  it("uploads what was read and resumes with the capture id only", async () => {
    const upload = vi.fn().mockResolvedValue({ captureId: "cap-1" });
    const read = vi.fn().mockResolvedValue({
      type: "sourceweft:page-read-result",
      version: 1,
      id: "r1",
      status: "ok",
      pages: [page],
    });
    const outcome = await readCurrentPage({
      item: item(),
      pinId: "pin-1",
      read,
      upload,
    });
    expect(read).toHaveBeenCalledWith({ pinId: "pin-1", want: "text" });
    expect(upload).toHaveBeenCalledWith({
      toolCallId: "call-1",
      pages: [page],
    });
    expect(outcome).toEqual({
      kind: "resume",
      resume: {
        decisions: [],
        currentPage: { status: "ok", captureId: "cap-1", interruptId: "int-1" },
      },
    });
  });

  it("passes on the extension's own failure without uploading", async () => {
    const upload = vi.fn();
    const outcome = await readCurrentPage({
      item: item(),
      pinId: "pin-1",
      read: async () => ({
        type: "sourceweft:page-read-result" as const,
        version: 1 as const,
        id: "r1",
        status: "page_changed" as const,
      }),
      upload,
    });
    expect(upload).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      kind: "resume",
      resume: currentPageResume(item(), { status: "page_changed" }),
    });
  });

  it("an upload failure resumes as failed", async () => {
    const read = async () => ({
      type: "sourceweft:page-read-result" as const,
      version: 1 as const,
      id: "r1",
      status: "ok" as const,
      pages: [page],
    });
    for (const [error, status] of [
      [new Error("network"), "failed"],
      [httpError(400, "VALIDATION_ERROR"), "failed"],
      [httpError(413, "CAPTURE_TOO_LARGE"), "too_large"],
    ] as const) {
      const outcome = await readCurrentPage({
        item: item(),
        pinId: "pin-1",
        read,
        upload: () => Promise.reject(error),
      });
      expect(outcome).toEqual({
        kind: "resume",
        resume: {
          decisions: [],
          currentPage: { status, interruptId: "int-1" },
        },
      });
    }
  });

  it("does not resume a turn that stopped waiting", async () => {
    const outcome = await readCurrentPage({
      item: item(),
      pinId: "pin-1",
      read: async () => ({
        type: "sourceweft:page-read-result" as const,
        version: 1 as const,
        id: "r1",
        status: "ok" as const,
        pages: [page],
      }),
      upload: () => Promise.reject(httpError(409, "CURRENT_PAGE_NOT_WAITING")),
    });
    expect(outcome).toEqual({ kind: "not_waiting" });
  });

  it("reports no answer when the side panel does not reply", async () => {
    const outcome = await readCurrentPage({
      item: item(),
      pinId: "pin-1",
      read: async () => null,
      upload: vi.fn(),
    });
    expect(outcome).toEqual({ kind: "no_answer" });
  });
});
