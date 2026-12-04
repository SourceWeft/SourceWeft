import { describe, expect, it } from "vitest";
import type { ThreadOrigin } from "@sourceweft/contracts";
import {
  BROWSER_OUTWARD_APPROVAL_DESCRIPTION,
  browserOutwardInterruptConfigs,
  browserOutwardToolNames,
  computeBrowserTurn,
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

const boundState = {
  usedAt: null,
  bindingUserId: "creator-1",
  deviceId: "device-1",
  deviceRevoked: false,
};

describe("computeBrowserTurn eligibility", () => {
  it("no state (chat gone) binds nothing and is not a browser turn", () => {
    expect(computeBrowserTurn(null, baseInput)).toEqual({
      boundDeviceId: null,
      isBrowserTurn: false,
    });
  });

  it("no browser selected and never used: not bound, not a browser turn", () => {
    expect(
      computeBrowserTurn(
        { usedAt: null, bindingUserId: null, deviceId: null, deviceRevoked: false },
        baseInput,
      ),
    ).toEqual({ boundDeviceId: null, isBrowserTurn: false });
  });

  it("creator's selected browser on a private top-level chat binds", () => {
    expect(computeBrowserTurn(boundState, baseInput)).toEqual({
      boundDeviceId: "device-1",
      isBrowserTurn: true,
    });
  });

  it("an unattended turn does not bind, but is still a browser turn", () => {
    expect(
      computeBrowserTurn(boundState, { ...baseInput, unattended: true }),
    ).toEqual({ boundDeviceId: null, isBrowserTurn: true });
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
        { ...boundState, deviceRevoked: true, usedAt: new Date() },
        baseInput,
      ),
    ).toEqual({ boundDeviceId: null, isBrowserTurn: true });
  });

  it("a chat that used a browser before is a browser turn even with no binding", () => {
    expect(
      computeBrowserTurn(
        {
          usedAt: new Date(),
          bindingUserId: null,
          deviceId: null,
          deviceRevoked: false,
        },
        baseInput,
      ),
    ).toEqual({ boundDeviceId: null, isBrowserTurn: true });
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
});
