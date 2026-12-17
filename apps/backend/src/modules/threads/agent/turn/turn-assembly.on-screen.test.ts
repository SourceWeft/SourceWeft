import { beforeEach, expect, test, vi } from "vitest";
import { buildVirtualSourceTree } from "@sourceweft/builtin-vfs";
import { createPreparedThreadTurn } from "../../../../test/prepared-turn";

const mocks = vi.hoisted(() => ({
  listVirtualFsSources: vi.fn(),
  resolveBrowserTurn: vi.fn(),
}));
vi.mock("../../../memory", () => ({ loadRuntimeMemories: async () => [] }));
vi.mock("../database-vfs-store", async (original) => ({
  ...(await original<typeof import("../database-vfs-store")>()),
  listVirtualFsSources: mocks.listVirtualFsSources,
}));
vi.mock("../../../browser/turn", async (original) => ({
  ...(await original<typeof import("../../../browser/turn")>()),
  resolveBrowserTurn: mocks.resolveBrowserTurn,
}));

import {
  buildRuntimePromptContext,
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
) {
  const { runtimePrompt } = await buildRuntimePromptContext({
    prepared: createPreparedThreadTurn({ onScreen, sourceIds }),
    toolCollection,
    sandboxRuntime: null,
  });
  // The block alone: the source list above it prints paths of its own.
  const start = runtimePrompt.indexOf("<on_screen>");
  return start === -1 ? "" : runtimePrompt.slice(start);
}

beforeEach(() => {
  mocks.listVirtualFsSources.mockReset().mockResolvedValue([]);
  mocks.resolveBrowserTurn
    .mockReset()
    .mockResolvedValue({ boundDeviceId: null, isBrowserTurn: false });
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

test("the side panel offers no page-reading tool, and asks for a browser only when none is selected", async () => {
  const none = await promptFor({ viewing: null, sidePanel });
  expect(none).toContain("no page-reading tool is available this turn");
  expect(none).not.toContain("read_current_page");
  expect(none).toContain("Browser for this chat");

  mocks.resolveBrowserTurn.mockResolvedValue({
    boundDeviceId: "device",
    isBrowserTurn: true,
  });
  expect(await promptFor({ viewing: null, sidePanel })).not.toContain(
    "Browser for this chat",
  );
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
