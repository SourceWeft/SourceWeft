import { describe, expect, it } from "vitest";
import type { ThreadOrigin } from "@sourceweft/contracts";
import {
  BROWSER_OUTWARD_APPROVAL_DESCRIPTION,
  browserMemoryMutationToolNames,
  browserOutwardInterruptConfigs,
  browserOutwardToolNames,
  browserPersistentWriteToolNames,
  computeBrowserTurn,
  computeThreadBrowserGuard,
  isPrivateAttendedTopLevelChat,
} from "./turn";

const baseThread = {
  id: "thread-1",
  createdBy: "creator-1",
  visibility: "private" as const,
  parentThreadId: null as string | null,
  origin: "user" as ThreadOrigin,
};

const baseInput = {
  userId: "creator-1",
  thread: baseThread,
  unattended: false,
  replaceTools: false,
};

type BrowserTurnState = Parameters<typeof computeBrowserTurn>[0] & object;

function state(overrides: Partial<BrowserTurnState> = {}): BrowserTurnState {
  return {
    usedAt: null,
    bindingUserId: null,
    deviceId: null,
    deviceRevoked: false,
    hasShareLink: false,
    rootBrowserTurn: false,
    ...overrides,
  };
}

const boundState = state({
  bindingUserId: "creator-1",
  deviceId: "device-1",
});

describe("computeBrowserTurn eligibility", () => {
  it("no state (chat gone) binds nothing and is not a browser turn", () => {
    expect(computeBrowserTurn(null, baseInput)).toMatchObject({
      boundDeviceId: null,
      isBrowserTurn: false,
    });
  });

  it("no browser selected and never used: not bound, not a browser turn", () => {
    expect(computeBrowserTurn(state(), baseInput)).toMatchObject({
      boundDeviceId: null,
      isBrowserTurn: false,
    });
  });

  it("creator's selected browser on a private top-level chat binds", () => {
    expect(computeBrowserTurn(boundState, baseInput)).toMatchObject({
      boundDeviceId: "device-1",
      isBrowserTurn: true,
    });
  });

  it("an unattended turn does not bind, but is still a browser turn", () => {
    expect(
      computeBrowserTurn(boundState, { ...baseInput, unattended: true }),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: true });
  });

  it("a replace-tools turn does not bind", () => {
    expect(
      computeBrowserTurn(boundState, { ...baseInput, replaceTools: true })
        .boundDeviceId,
    ).toBeNull();
  });

  it("a sub-agent conversation (has a parent) does not bind", () => {
    expect(
      computeBrowserTurn(boundState, {
        ...baseInput,
        thread: { ...baseThread, parentThreadId: "parent-1" },
      }).boundDeviceId,
    ).toBeNull();
  });

  it("a scheduled-origin turn does not bind", () => {
    expect(
      computeBrowserTurn(boundState, {
        ...baseInput,
        thread: { ...baseThread, origin: "scheduled" },
      }).boundDeviceId,
    ).toBeNull();
  });

  it("a host-owned conversation does not bind", () => {
    expect(
      computeBrowserTurn(boundState, {
        ...baseInput,
        thread: { ...baseThread, origin: "assistant_router" },
      }).boundDeviceId,
    ).toBeNull();
  });

  it("a non-creator actor does not bind", () => {
    expect(
      computeBrowserTurn(boundState, { ...baseInput, userId: "other-1" })
        .boundDeviceId,
    ).toBeNull();
  });

  it("a non-private (workspace/public-link) chat does not bind", () => {
    expect(
      computeBrowserTurn(boundState, {
        ...baseInput,
        thread: { ...baseThread, visibility: "workspace" },
      }).boundDeviceId,
    ).toBeNull();
  });

  it("a revoked bound device does not bind, but used-before keeps it a browser turn", () => {
    expect(
      computeBrowserTurn(
        state({ ...boundState, deviceRevoked: true, usedAt: new Date() }),
        baseInput,
      ),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: true });
  });

  it("a chat that used a browser before is a browser turn even with no binding", () => {
    expect(
      computeBrowserTurn(state({ usedAt: new Date() }), baseInput),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: true });
  });

  // I1: a chat with an active share link keeps its `private` visibility but must
  // not bind a browser — while still staying a browser turn so outward sends
  // keep gating.
  it("an active share link does not bind, but stays a browser turn", () => {
    expect(
      computeBrowserTurn(state({ ...boundState, hasShareLink: true }), baseInput),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: true });
  });

  it("a shared chat that only selected a browser is still a browser turn", () => {
    expect(
      computeBrowserTurn(
        state({ bindingUserId: "creator-1", deviceId: "device-1", hasShareLink: true }),
        baseInput,
      ).isBrowserTurn,
    ).toBe(true);
  });

  // I6: a turn on a sub-agent child chat (parentThreadId set) never binds, but
  // inherits the root chat's browser gate via rootBrowserTurn.
  it("a child chat inherits the root's browser gate but never binds", () => {
    expect(
      computeBrowserTurn(state({ rootBrowserTurn: true }), {
        ...baseInput,
        thread: { ...baseThread, parentThreadId: "root-1" },
      }),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: true });
  });

  it("a child chat whose root never touched a browser is not a browser turn", () => {
    expect(
      computeBrowserTurn(state({ rootBrowserTurn: false }), {
        ...baseInput,
        thread: { ...baseThread, parentThreadId: "root-1" },
      }),
    ).toMatchObject({ boundDeviceId: null, isBrowserTurn: false });
  });

  // Eligible is "a browser may be chosen here": the side panel's prompt offers
  // the picker by it, so it must not depend on one being chosen.
  it("says whether this chat may have a browser, chosen or not", () => {
    const eligible = (
      input: Partial<typeof baseInput>,
      chat: Partial<BrowserTurnState> = {},
    ) => computeBrowserTurn(state(chat), { ...baseInput, ...input }).eligible;

    expect(eligible({})).toBe(true);
    expect(computeBrowserTurn(boundState, baseInput).eligible).toBe(true);
    expect(eligible({ userId: "someone-else" })).toBe(false);
    expect(eligible({}, { hasShareLink: true })).toBe(false);
    expect(eligible({ unattended: true })).toBe(false);
    expect(eligible({ replaceTools: true })).toBe(false);
    expect(
      eligible({ thread: { ...baseThread, parentThreadId: "root" } }),
    ).toBe(false);
    expect(eligible({ thread: { ...baseThread, origin: "scheduled" } })).toBe(
      false,
    );
    expect(computeBrowserTurn(null, baseInput).eligible).toBe(false);
  });
});

describe("browserOutwardToolNames", () => {
  it("gates web, image, outward sandbox tools, every MCP tool and connector reads that are bound", () => {
    const gated = browserOutwardToolNames({
      boundToolNames: [
        "web_fetch",
        "web_search",
        "generate_image",
        "execute",
        "prepare_sandbox_workspace",
        "collect_sandbox_outputs",
        "read_file",
        "mcp__srv__list",
        "search_gmail",
        "ls",
      ],
      mcpToolNames: ["mcp__srv__list", "mcp__srv__unbound"],
      connectorReadToolNames: ["search_gmail", "read_notion_unbound"],
    });
    expect([...gated].sort()).toEqual(
      [
        "execute",
        "generate_image",
        "mcp__srv__list",
        "prepare_sandbox_workspace",
        "search_gmail",
        "web_fetch",
        "web_search",
      ].sort(),
    );
    // collect_sandbox_outputs only pulls results back in, so it is not gated.
    expect(gated.has("collect_sandbox_outputs")).toBe(false);
    // Non-outward bound tools are never gated.
    expect(gated.has("read_file")).toBe(false);
    expect(gated.has("ls")).toBe(false);
    // Outward tools not actually bound are not gated.
    expect(gated.has("mcp__srv__unbound")).toBe(false);
    expect(gated.has("read_notion_unbound")).toBe(false);
  });

  it("gates the outward sandbox tools only when they are bound this turn", () => {
    const gated = browserOutwardToolNames({
      boundToolNames: ["read_file"],
      mcpToolNames: [],
      connectorReadToolNames: [],
    });
    expect(gated.has("execute")).toBe(false);
    expect(gated.has("prepare_sandbox_workspace")).toBe(false);
  });

  it("gates every tool that calls an external model provider, not only image generation", () => {
    // Each of these declares a `requirements.modelKind` (image / tts / vision),
    // so each sends its input out to a provider. Before the generic lookup only
    // the first image tool was gated; a bound narration (tts) or vision
    // validator slipped through. All of them must now gate when bound.
    const gated = browserOutwardToolNames({
      boundToolNames: [
        "generate_image",
        "generate_video_assets",
        "generate_video_narration",
        "validate_video_presentation",
        "review_html_visuals",
        "review_deck_visuals",
        "read_file",
      ],
      mcpToolNames: [],
      connectorReadToolNames: [],
    });
    expect(gated.has("generate_image")).toBe(true);
    expect(gated.has("generate_video_assets")).toBe(true);
    expect(gated.has("generate_video_narration")).toBe(true);
    expect(gated.has("validate_video_presentation")).toBe(true);
    expect(gated.has("review_html_visuals")).toBe(true);
    expect(gated.has("review_deck_visuals")).toBe(true);
    // A read-only tool with no model-provider requirement is still not gated.
    expect(gated.has("read_file")).toBe(false);
  });
});

describe("browserOutwardInterruptConfigs", () => {
  it("forces approve/reject on every gated name", () => {
    const configs = browserOutwardInterruptConfigs(["web_fetch", "search_gmail"]);
    expect(Object.keys(configs).sort()).toEqual(["search_gmail", "web_fetch"]);
    for (const config of Object.values(configs)) {
      expect(config.allowedDecisions).toEqual(["approve", "reject"]);
      expect(config.description).toBe(BROWSER_OUTWARD_APPROVAL_DESCRIPTION);
    }
  });

  // Small item (b): the one description now also covers the sandbox, model
  // provider (image/tts/vision) and memory tools it is shown for.
  it("the approval description names memory and model-provider work, not only web/image/MCP/connector reads", () => {
    const text = BROWSER_OUTWARD_APPROVAL_DESCRIPTION.toLowerCase();
    expect(text).toContain("memory");
    expect(text).toContain("sandbox");
    expect(text).toMatch(/audio|vision|tts/);
  });
});

// I2: on a browser turn, memory writes and persistent file/VFS writers must be
// kept out of a page's silent reach.
describe("browserMemoryMutationToolNames", () => {
  it("returns the bound memory tools on a browser turn, empty off one", () => {
    const bound = ["memory_save", "memory_forget", "read_file"];
    expect(
      [
        ...browserMemoryMutationToolNames({ isBrowserTurn: true, boundToolNames: bound }),
      ].sort(),
    ).toEqual(["memory_forget", "memory_save"]);
    expect(
      browserMemoryMutationToolNames({ isBrowserTurn: false, boundToolNames: bound })
        .size,
    ).toBe(0);
  });

  it("returns only memory tools actually bound this turn", () => {
    expect(
      [
        ...browserMemoryMutationToolNames({
          isBrowserTurn: true,
          boundToolNames: ["read_file"],
        }),
      ],
    ).toEqual([]);
  });
});

describe("browserPersistentWriteToolNames", () => {
  it("gates bound workfile/artifact/VFS writers on a browser turn, empty off one", () => {
    const bound = [
      "write_file",
      "edit_file",
      "publish_artifact",
      "collect_sandbox_outputs",
      "read_file",
      "ls",
    ];
    const gated = browserPersistentWriteToolNames({
      isBrowserTurn: true,
      boundToolNames: bound,
    });
    expect([...gated].sort()).toEqual(
      [
        "collect_sandbox_outputs",
        "edit_file",
        "publish_artifact",
        "write_file",
      ].sort(),
    );
    // Read-only tools are never persistent writers.
    expect(gated.has("read_file")).toBe(false);
    expect(gated.has("ls")).toBe(false);
    // Off a browser turn nothing is gated.
    expect(
      browserPersistentWriteToolNames({ isBrowserTurn: false, boundToolNames: bound })
        .size,
    ).toBe(0);
  });

  it("returns only writers actually bound this turn", () => {
    expect(
      browserPersistentWriteToolNames({
        isBrowserTurn: true,
        boundToolNames: ["read_file"],
      }).size,
    ).toBe(0);
  });
});

describe("computeThreadBrowserGuard (chat-view remote-image guard, Issue #810 I3)", () => {
  it("is off for a chat that neither selected nor used a browser, with no root", () => {
    expect(
      computeThreadBrowserGuard({ ownSignal: false, rootSignal: false }),
    ).toBe(false);
  });

  it("is on when the thread itself selected or used a browser", () => {
    expect(
      computeThreadBrowserGuard({ ownSignal: true, rootSignal: false }),
    ).toBe(true);
  });

  it("a sub-agent child chat inherits the root chat's browser signal", () => {
    // The child never binds a browser of its own (ownSignal false) but its root
    // drove one, so a standalone child-thread view must still be guarded.
    expect(
      computeThreadBrowserGuard({ ownSignal: false, rootSignal: true }),
    ).toBe(true);
  });
});

// The browser tools (#810) and read_current_page (#793) share one rule for who
// may use them; computeBrowserTurn's `eligible` is that rule plus "the chat
// still exists".
describe("isPrivateAttendedTopLevelChat", () => {
  const chat = { ...baseInput, hasShareLink: false };

  it("holds for the creator's attended, private, unshared, top-level chat", () => {
    expect(isPrivateAttendedTopLevelChat(chat)).toBe(true);
  });

  it.each([
    ["another person", { userId: "other-1" }],
    ["nobody present", { unattended: true }],
    ["replaced tools", { replaceTools: true }],
    ["a share link", { hasShareLink: true }],
    ["workspace visibility", { thread: { ...baseThread, visibility: "workspace" as const } }],
    ["a sub-agent chat", { thread: { ...baseThread, parentThreadId: "root-1" } }],
    ["a scheduled run", { thread: { ...baseThread, origin: "scheduled" as ThreadOrigin } }],
    ["a host-owned chat", { thread: { ...baseThread, origin: "assistant_router" as ThreadOrigin } }],
  ])("does not hold with %s", (_name, override) => {
    expect(isPrivateAttendedTopLevelChat({ ...chat, ...override })).toBe(false);
  });

  it("is exactly computeBrowserTurn's eligible", () => {
    for (const override of [
      {},
      { userId: "other-1" },
      { unattended: true },
      { replaceTools: true },
      { hasShareLink: true },
      { thread: { ...baseThread, parentThreadId: "root-1" } },
      { thread: { ...baseThread, visibility: "workspace" as const } },
      { thread: { ...baseThread, origin: "scheduled" as ThreadOrigin } },
      {
        thread: { ...baseThread, origin: "assistant_router" as ThreadOrigin },
      },
    ]) {
      const input = { ...chat, ...override };
      expect(
        computeBrowserTurn(state({ hasShareLink: input.hasShareLink }), input)
          .eligible,
      ).toBe(isPrivateAttendedTopLevelChat(input));
    }
  });
});
