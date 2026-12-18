import { beforeEach, expect, test, vi } from "vitest";
import { buildVirtualSourceTree } from "@sourceweft/builtin-vfs";
import { createPreparedThreadTurn } from "../../../../test/prepared-turn";
import { createBrowserTurn } from "../../../../test/browser-turn";
import type { BrowserTurn } from "../../../browser/turn";

const mocks = vi.hoisted(() => ({
  listVirtualFsSources: vi.fn(),
  resolveBrowserTurn: vi.fn(),
  markBrowserUsed: vi.fn(),
}));
vi.mock("../../../memory", () => ({ loadRuntimeMemories: async () => [] }));
vi.mock("../database-vfs-store", async (original) => ({
  ...(await original<typeof import("../database-vfs-store")>()),
  listVirtualFsSources: mocks.listVirtualFsSources,
}));
vi.mock("../../../browser/turn", async (original) => ({
  ...(await original<typeof import("../../../browser/turn")>()),
  resolveBrowserTurn: mocks.resolveBrowserTurn,
  markBrowserUsed: mocks.markBrowserUsed,
}));

import {
  buildRuntimePromptContext,
  resolveBrowserTurnForPreparedTurn,
  type ToolCollection,
} from "./turn-assembly";

const toolCollection = {
  skillTools: [],
  webTools: [],
  artifactTools: [],
  mcpTools: [],
  promptProviders: [],
} as unknown as ToolCollection;

function source(sourceId: string, title: string, parentSourceId?: string) {
  return {
    sourceId,
    sourceType: "file_upload" as const,
    parentSourceId: parentSourceId ?? null,
    title,
    fileName: null,
    chunkCount: 1,
    sizeBytes: null,
    mimeType: null,
    updatedAt: new Date(0),
  };
}

const openSource = {
  context: {
    kind: "source" as const,
    id: "open-source-id",
    title: "Open paper",
  },
  sourceId: "open-source-id",
};
const sidePanel = { version: 1 as const, canRead: ["text" as const] };

async function promptFor(
  onScreen: NonNullable<
    ReturnType<typeof createPreparedThreadTurn>["onScreen"]
  > | null,
  sourceIds: string[] = [],
  selection: string[] = sourceIds,
) {
  // The block alone: the source list above it prints paths of its own.
  const prompt = await fullPromptFor(onScreen, sourceIds, selection);
  const start = prompt.indexOf("<on_screen>");
  return start === -1 ? "" : prompt.slice(start);
}

/** The turn's browser facts the runner resolved once and passes in. */
let browserTurn: BrowserTurn = createBrowserTurn({ eligible: true });

async function fullPromptFor(
  onScreen: ReturnType<typeof createPreparedThreadTurn>["onScreen"],
  sourceIds: string[],
  selection: string[],
) {
  const { runtimePrompt } = await buildRuntimePromptContext({
    prepared: createPreparedThreadTurn({
      onScreen,
      sourceIds,
      sourceScope: { effectiveSourceIds: selection },
    }),
    toolCollection,
    sandboxRuntime: null,
    browserTurn,
  });
  return runtimePrompt;
}

beforeEach(() => {
  browserTurn = createBrowserTurn({ eligible: true });
  mocks.listVirtualFsSources.mockReset().mockResolvedValue([]);
  mocks.resolveBrowserTurn.mockReset().mockResolvedValue({
    boundDeviceId: null,
    isBrowserTurn: false,
    eligible: true,
  });
  mocks.markBrowserUsed.mockReset().mockResolvedValue(undefined);
});

test("an open source gets the path the file tools list it under, folder included", async () => {
  mocks.listVirtualFsSources.mockResolvedValue(
    buildVirtualSourceTree([
      { ...source("folder", "Papers"), sourceType: "directory" },
      source("open-source-id", "Open paper", "folder"),
    ]),
  );
  const prompt = await promptFor({ viewing: openSource, sidePanel: null }, [
    "open-source-id",
  ]);
  expect(prompt).toContain('path="/kb/Papers/Open-paper__src_open-sou.md"');
  expect(mocks.resolveBrowserTurn).not.toHaveBeenCalled();
});

test("with too many sources to list, the path comes from the tools' own listing", async () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    source(`other-${index}`, `Other ${index}`),
  );
  const all = buildVirtualSourceTree([
    ...many,
    source("open-source-id", "Open paper"),
  ]);
  mocks.listVirtualFsSources.mockImplementation(
    async (input: { limit?: number }) => all.slice(0, input.limit ?? 500),
  );
  const ids = all.map((item) => item.sourceId);
  expect(
    await promptFor({ viewing: openSource, sidePanel: null }, ids),
  ).toContain('path="/kb/Open-paper__src_open-sou.md"');
});

test("an open source outside the selection is not listed as selected, and keeps its path", async () => {
  const all = [
    source("selected-id", "Selected paper"),
    { ...source("folder", "Papers"), sourceType: "directory" as const },
    source("open-source-id", "Open paper", "folder"),
  ];
  mocks.listVirtualFsSources.mockImplementation(
    async (input: { sourceIds: string[] }) =>
      buildVirtualSourceTree(
        // The real query adds the folders above a listed source.
        all.filter(
          (item) =>
            input.sourceIds.includes(item.sourceId) ||
            (item.sourceId === "folder" &&
              input.sourceIds.includes("open-source-id")),
        ),
      ),
  );
  const prompt = await fullPromptFor(
    { viewing: openSource, sidePanel: null },
    ["selected-id", "open-source-id"],
    ["selected-id"],
  );
  const manifest = prompt.slice(
    prompt.indexOf("<selected_source_manifest>"),
    prompt.indexOf("</selected_source_manifest>"),
  );
  expect(manifest).toContain("Selected paper");
  expect(manifest).not.toContain("Open paper");
  expect(prompt.slice(prompt.indexOf("<on_screen>"))).toContain(
    'path="/kb/Papers/Open-paper__src_open-sou.md"',
  );
});

test("the agent is told when generation would leave the open source out, and only then", async () => {
  const view = { viewing: openSource, sidePanel: null };
  const line = "do not include this document";
  expect(
    await promptFor(view, ["other", "open-source-id"], ["other"]),
  ).toContain(line);
  // Selected, and nothing selected: generation does use it.
  expect(await promptFor(view, ["open-source-id"])).not.toContain(line);
  expect(await promptFor(view, ["open-source-id"], [])).not.toContain(line);
  // Not a source at all.
  expect(
    await promptFor(
      {
        viewing: {
          context: { kind: "artifact", id: "artifact", title: "Table" },
          sourceId: null,
        },
        sidePanel: null,
      },
      ["other"],
    ),
  ).not.toContain(line);
});

test("a source the file tools do not list is described without a path", async () => {
  const prompt = await promptFor({ viewing: openSource, sidePanel: null }, [
    "open-source-id",
  ]);
  expect(prompt).toContain('title="Open paper"');
  expect(prompt).not.toContain(' path="');
});

test("a file keeps its own path and reads no source listing", async () => {
  const prompt = await promptFor({
    viewing: {
      context: {
        kind: "workfile",
        id: "file",
        title: "plan.md",
        path: "/files/plan.md",
      },
      sourceId: null,
    },
    sidePanel: null,
  });
  expect(prompt).toContain('path="/files/plan.md"');
  expect(mocks.listVirtualFsSources).not.toHaveBeenCalled();
});

test("the side panel offers the browser picker only where this chat has one and nothing is chosen", async () => {
  const ownTabs = "see only this chat's own tabs";
  const available = await promptFor({ viewing: null, sidePanel });
  expect(available).not.toContain("read_current_page");
  expect(available).toContain("Browser for this chat");
  expect(available).not.toContain(ownTabs);

  browserTurn = createBrowserTurn({
    boundDeviceId: "device",
    isBrowserTurn: true,
    eligible: true,
  });
  const selected = await promptFor({ viewing: null, sidePanel });
  expect(selected).not.toContain("Browser for this chat");
  expect(selected).toContain(ownTabs);

  // A shared or someone else's chat: the picker is hidden there.
  browserTurn = createBrowserTurn();
  const ineligible = await promptFor({ viewing: null, sidePanel });
  expect(ineligible).not.toContain("Browser for this chat");
  expect(ineligible).not.toContain(ownTabs);
  expect(ineligible).toContain("cannot click, type or fill in");
});

test("without a side panel the prompt does not mention one, and the preview stays", async () => {
  const prompt = await promptFor({
    viewing: {
      context: { kind: "artifact", id: "artifact", title: "Table" },
      sourceId: null,
    },
    sidePanel: null,
  });
  expect(prompt).toContain('kind="artifact"');
  expect(prompt).not.toContain("<side_panel>");
});

test("nothing on screen adds nothing to the prompt", async () => {
  expect(await promptFor(null)).toBe("");
});

test("a browser turn resolved once for the turn is used as given, not read again", async () => {
  const { runtimePrompt } = await buildRuntimePromptContext({
    prepared: createPreparedThreadTurn({
      onScreen: { viewing: null, sidePanel },
    }),
    toolCollection,
    sandboxRuntime: null,
    browserTurn: {
      boundDeviceId: "device",
      isBrowserTurn: true,
      eligible: true,
    },
  });
  expect(mocks.resolveBrowserTurn).not.toHaveBeenCalled();
  expect(runtimePrompt).toContain("see only this chat's own tabs");
});

test("the prompt never offers read_current_page while the tool is not bound", async () => {
  // Eligible chat, a side panel that reads text: the tool still is not bound
  // this turn, so the prompt must not claim it.
  const prompt = await promptFor({
    viewing: null,
    sidePanel: { version: 1, canRead: ["text", "screenshot", "tabs"] },
  });
  expect(prompt).not.toContain("read_current_page");
  expect(prompt).toContain("that you cannot read this turn");
});

test("a page-read resume marks the chat before the browser turn is resolved", async () => {
  const order: string[] = [];
  mocks.markBrowserUsed.mockImplementation(async () => {
    order.push("mark");
  });
  mocks.resolveBrowserTurn.mockImplementation(async () => {
    order.push("resolve");
    return { boundDeviceId: null, isBrowserTurn: true, eligible: true };
  });
  const prepared = createPreparedThreadTurn({
    toolApprovalResume: {
      decisions: [],
      currentPage: { status: "ok", captureId: "cap-1" },
    },
  });
  await resolveBrowserTurnForPreparedTurn(prepared);
  expect(order).toEqual(["mark", "resolve"]);
  expect(mocks.markBrowserUsed).toHaveBeenCalledWith(prepared.thread.id);
});

test("a declined page read does not mark the chat", async () => {
  await resolveBrowserTurnForPreparedTurn(
    createPreparedThreadTurn({
      toolApprovalResume: {
        decisions: [],
        currentPage: { status: "declined" },
      },
    }),
  );
  expect(mocks.markBrowserUsed).not.toHaveBeenCalled();
  expect(mocks.resolveBrowserTurn).toHaveBeenCalledTimes(1);
});
