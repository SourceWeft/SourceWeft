import { describe, expect, it, vi } from "vitest";
import type { OnScreen } from "@sourceweft/contracts/on-screen";
import type { ThreadOrigin } from "@sourceweft/contracts";
import {
  browserOutwardToolNames,
  computeBrowserTurn,
  isPrivateAttendedTopLevelChat,
} from "../browser/turn";
import {
  markPageReadBeforeResume,
  pageReadEligibility,
  withoutUnusablePageTitle,
} from "./eligibility";

const sidePanel = (canRead: NonNullable<OnScreen["sidePanel"]>["canRead"]) =>
  ({ sidePanel: { version: 1, canRead } }) satisfies OnScreen;

const ALL = sidePanel(["text", "screenshot", "pdf", "youtube", "tabs"]);

const baseThread = {
  id: "thread-1",
  createdBy: "creator-1",
  visibility: "private" as "private" | "workspace" | "public_link",
  parentThreadId: null as string | null,
  origin: "user" as ThreadOrigin,
};

const baseChat = {
  userId: "creator-1",
  thread: baseThread,
  unattended: false,
  replaceTools: false,
  hasShareLink: false,
};

function boundFor(chat: Partial<typeof baseChat>): boolean {
  return pageReadEligibility({
    onScreen: ALL,
    privateAttendedTopLevel: isPrivateAttendedTopLevelChat({
      ...baseChat,
      ...chat,
    }),
    supportsImageInput: true,
  }).bound;
}

describe("pageReadEligibility", () => {
  it("binds for the person's own attended, private, unshared, top-level chat", () => {
    expect(boundFor({})).toBe(true);
  });

  it("does not bind for anyone but the chat's creator", () => {
    expect(boundFor({ userId: "someone-else" })).toBe(false);
  });

  it("does not bind when nobody is present", () => {
    expect(boundFor({ unattended: true })).toBe(false);
  });

  it("does not bind in a workspace-visible chat", () => {
    expect(
      boundFor({ thread: { ...baseThread, visibility: "workspace" } }),
    ).toBe(false);
  });

  it("does not bind in a chat with a share link", () => {
    expect(boundFor({ hasShareLink: true })).toBe(false);
  });

  it("does not bind in a sub-agent chat", () => {
    expect(
      boundFor({ thread: { ...baseThread, parentThreadId: "root-1" } }),
    ).toBe(false);
  });

  it("does not bind in a scheduled run", () => {
    expect(boundFor({ thread: { ...baseThread, origin: "scheduled" } })).toBe(
      false,
    );
  });

  it("does not bind in a host-owned chat", () => {
    expect(
      boundFor({ thread: { ...baseThread, origin: "assistant_router" } }),
    ).toBe(false);
  });

  it("does not bind in a chat whose tools are replaced", () => {
    expect(boundFor({ replaceTools: true })).toBe(false);
  });

  it("does not bind outside the side panel", () => {
    for (const onScreen of [null, {} satisfies OnScreen]) {
      expect(
        pageReadEligibility({
          onScreen,
          privateAttendedTopLevel: true,
          supportsImageInput: true,
        }),
      ).toEqual({ bound: false, wants: [] });
    }
  });

  it("does not bind when the side panel can read nothing (canRead: [])", () => {
    expect(
      pageReadEligibility({
        onScreen: sidePanel([]),
        privateAttendedTopLevel: true,
        supportsImageInput: true,
      }),
    ).toEqual({ bound: false, wants: [] });
  });

  it("offers every kind the side panel reads and the tool can ask for", () => {
    expect(
      pageReadEligibility({
        onScreen: ALL,
        privateAttendedTopLevel: true,
        supportsImageInput: true,
      }),
    ).toEqual({ bound: true, wants: ["text", "screenshot", "tabs"] });
  });

  it("leaves screenshot out when the model cannot see images", () => {
    expect(
      pageReadEligibility({
        onScreen: ALL,
        privateAttendedTopLevel: true,
        supportsImageInput: false,
      }),
    ).toEqual({ bound: true, wants: ["text", "tabs"] });
  });

  it("does not bind when the only readable kind is a screenshot the model cannot see", () => {
    expect(
      pageReadEligibility({
        onScreen: sidePanel(["screenshot"]),
        privateAttendedTopLevel: true,
        supportsImageInput: false,
      }),
    ).toEqual({ bound: false, wants: [] });
  });

  it("wants only what the side panel says it can read", () => {
    expect(
      pageReadEligibility({
        onScreen: sidePanel(["text"]),
        privateAttendedTopLevel: true,
        supportsImageInput: true,
      }),
    ).toEqual({ bound: true, wants: ["text"] });
  });
});

/**
 * A stand-in for the chat row: `markBrowserUsed` sets `browser_used_at`, which
 * `computeBrowserTurn` reads to decide whether outward sends need approval.
 */
function resumedTurn(
  currentPage: Parameters<typeof markPageReadBeforeResume>[0]["resume"],
  options: { captureStored?: boolean } = {},
) {
  let usedAt: Date | null = null;
  const markBrowserUsed = vi.fn(async () => {
    usedAt ??= new Date();
  });
  // The server's own record: a capture uploaded for this chat's waiting call.
  const hasCaptures = vi.fn(async () => options.captureStored === true);
  return {
    markBrowserUsed,
    hasCaptures,
    async run() {
      await markPageReadBeforeResume(
        { workspaceId: "ws-1", threadId: "thread-1", resume: currentPage },
        { markBrowserUsed, hasCaptures },
      );
      const turn = computeBrowserTurn(
        {
          usedAt,
          bindingUserId: null,
          deviceId: null,
          deviceRevoked: false,
          hasShareLink: false,
          rootBrowserTurn: false,
        },
        {
          userId: "creator-1",
          thread: baseThread,
          unattended: false,
          replaceTools: false,
        },
      );
      return turn.isBrowserTurn
        ? browserOutwardToolNames({
            boundToolNames: ["web_search", "read_file"],
            mcpToolNames: [],
            connectorReadToolNames: [],
          })
        : new Set<string>();
    },
  };
}

describe("markPageReadBeforeResume", () => {
  it("web_search needs approval in the resumed turn after a page was read", async () => {
    const turn = resumedTurn({
      decisions: [],
      currentPage: { status: "ok", captureId: "cap-1" },
    });
    expect(await turn.run()).toEqual(new Set(["web_search"]));
    expect(turn.markBrowserUsed).toHaveBeenCalledWith("thread-1");
  });

  it("… but not after a declined read", async () => {
    const turn = resumedTurn({
      decisions: [],
      currentPage: { status: "declined" },
    });
    expect(await turn.run()).toEqual(new Set());
    expect(turn.markBrowserUsed).not.toHaveBeenCalled();
  });

  it("a capture uploaded and then declined still needs approval", async () => {
    // The client's claim is not the record: page text reached the server.
    const turn = resumedTurn(
      { decisions: [], currentPage: { status: "declined" } },
      { captureStored: true },
    );
    expect(await turn.run()).toEqual(new Set(["web_search"]));
    expect(turn.hasCaptures).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      threadId: "thread-1",
    });
  });

  it("claiming ok without a capture only makes the chat stricter", async () => {
    const turn = resumedTurn(
      { decisions: [], currentPage: { status: "ok", captureId: "forged" } },
      { captureStored: false },
    );
    expect(await turn.run()).toEqual(new Set(["web_search"]));
  });

  it("does nothing for a turn that is not a page-read resume", async () => {
    for (const resume of [
      null,
      { decisions: [{ type: "approve" as const }] },
    ]) {
      const turn = resumedTurn(resume, { captureStored: true });
      expect(await turn.run()).toEqual(new Set());
      expect(turn.markBrowserUsed).not.toHaveBeenCalled();
      // A plain approval does not look in storage at all.
      expect(turn.hasCaptures).not.toHaveBeenCalled();
    }
  });

  it("fails the turn rather than resume ungated when the mark cannot be written", async () => {
    await expect(
      markPageReadBeforeResume(
        {
          workspaceId: "ws-1",
          threadId: "thread-1",
          resume: {
            decisions: [],
            currentPage: { status: "ok", captureId: "cap-1" },
          },
        },
        {
          markBrowserUsed: async () => {
            throw new Error("db down");
          },
          hasCaptures: async () => false,
        },
      ),
    ).rejects.toThrow("db down");
  });
});

describe("the page title kept with a request (design 5.8, data minimization)", () => {
  const titled = (canRead: NonNullable<OnScreen["sidePanel"]>["canRead"]) => ({
    content: "what is this?",
    onScreen: {
      viewing: { kind: "artifact" as const, id: "art_1" },
      sidePanel: { version: 1 as const, canRead, page: { title: "Bank" } },
    },
  });
  const usable = vi.fn(async () => false);
  const scope = { userId: "creator-1", thread: baseThread };

  it("is kept when the tool could be bound this turn", async () => {
    const request = titled(["text"]);
    expect(
      await withoutUnusablePageTitle(request, scope, { hasShareLink: usable }),
    ).toBe(request);
  });

  it("is dropped, the rest of the side panel kept, when the tool cannot be bound", async () => {
    const cases = [
      // Someone other than the chat's creator asks from their panel.
      { request: titled(["text"]), scope: { ...scope, userId: "member-2" } },
      // A workspace-visible chat.
      {
        request: titled(["text"]),
        scope: {
          ...scope,
          thread: { ...baseThread, visibility: "workspace" as const },
        },
      },
      // Nothing the tool can ask for (a screenshot is never offered yet).
      { request: titled(["screenshot"]), scope },
    ];
    for (const { request, scope: chat } of cases) {
      const kept = await withoutUnusablePageTitle(request, chat, {
        hasShareLink: usable,
      });
      expect(kept.onScreen?.sidePanel).toEqual({
        version: 1,
        canRead: request.onScreen.sidePanel.canRead,
      });
      expect(kept.onScreen?.viewing).toEqual(request.onScreen.viewing);
      expect(kept.content).toBe(request.content);
    }
    // A chat with a share link.
    const shared = await withoutUnusablePageTitle(titled(["text"]), scope, {
      hasShareLink: async () => true,
    });
    expect(shared.onScreen?.sidePanel).not.toHaveProperty("page");
    // Unattended turns never bind it.
    const unattended = await withoutUnusablePageTitle(
      { ...titled(["text"]), unattended: true as const },
      scope,
      { hasShareLink: usable },
    );
    expect(unattended.onScreen?.sidePanel).not.toHaveProperty("page");
  });

  it("looks nothing up for a request without a title", async () => {
    const lookup = vi.fn(async () => false);
    const request = {
      onScreen: {
        sidePanel: { version: 1 as const, canRead: ["text" as const] },
      },
    };
    expect(
      await withoutUnusablePageTitle(
        request,
        { ...scope, userId: "x" },
        {
          hasShareLink: lookup,
        },
      ),
    ).toBe(request);
    expect(
      await withoutUnusablePageTitle({}, scope, { hasShareLink: lookup }),
    ).toEqual({});
    expect(lookup).not.toHaveBeenCalled();
  });
});
