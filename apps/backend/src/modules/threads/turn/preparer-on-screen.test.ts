import { beforeEach, expect, test, vi } from "vitest";
import type { MessageRecord } from "../../content/types";

/**
 * The source open in preview joins one turn's reading scope (Issue #793).
 * The preparer is real; what it reads from the database is stubbed.
 */
const state = vi.hoisted(() => ({
  selection: [] as string[],
  messages: [] as unknown[],
  resolveViewing: vi.fn(),
  updateSelection: vi.fn(),
}));

vi.mock("../../on-screen-context/viewing", () => ({
  resolveViewing: state.resolveViewing,
}));
vi.mock("../../workspace/guards", () => ({
  requireContentWorkspace: async () => ({ id: "ws", organizationId: "team" }),
}));
vi.mock("../thread/repository", () => ({
  findThreadRecord: async () => ({
    id: "thread",
    title: "Thread",
    origin: "user",
    personaId: null,
    modelSettings: {},
  }),
  updateThreadModelSettingsRecord: async () => null,
}));
vi.mock("../source-selection-service", () => ({
  loadThreadSourceSelection: async () => ({
    revision: 3,
    selectedSourceIds: state.selection,
  }),
  updateThreadSourceSelection: state.updateSelection,
}));
vi.mock("../../sources/service", () => ({
  resolveSourceIdsByTitles: async () => [],
  resolveSourceTreeScope: async (input: { selectedSourceIds: string[] }) => ({
    requestedSourceIds: input.selectedSourceIds,
    effectiveSourceIds: input.selectedSourceIds,
    selectedDirectoryIds: [],
    expandedDescendantSourceIds: [],
  }),
}));
vi.mock("./source-validation", () => ({ assertSourcesExist: async () => {} }));
vi.mock("../message-repository", () => ({
  findMessageRecord: async () => null,
  listMessageRecordsByThread: async () => state.messages,
  createMessageRecord: async (input: MessageRecord) => {
    const record = { ...input, createdAt: new Date(0).toISOString() };
    state.messages.push(record);
    return record;
  },
  updateMessageMetadataRecord: async (input: {
    messageId: string;
    metadata: Record<string, unknown>;
  }) => {
    const record = (state.messages as MessageRecord[]).find(
      (message) => message.id === input.messageId,
    );
    if (!record) return null;
    record.metadata = input.metadata;
    return record;
  },
  persistMessageProjection: async (input: {
    messageId: string;
    project: (current: MessageRecord) => {
      metadata: Record<string, unknown>;
    };
  }) => {
    const record = (state.messages as MessageRecord[]).find(
      (message) => message.id === input.messageId,
    )!;
    record.metadata = input.project(record).metadata;
    return record;
  },
}));
vi.mock("./model-resolution", () => ({
  resolveThreadChatProfile: async () => ({
    profileAlias: "chat",
    modelAlias: "model",
  }),
  resolveActiveChatProfileByAlias: async () => ({
    profileAlias: "chat",
    modelAlias: "model",
    configJson: {},
  }),
}));
vi.mock("../model-settings", async (original) => ({
  ...(await original<typeof import("../model-settings")>()),
  pruneUnavailableThreadModelAliases: async (settings: unknown) => settings,
  validateThreadModelSettings: async () => undefined,
  resolveThreadModelSettingsSnapshots: async (settings: unknown) => settings,
}));
vi.mock("../../skills/selection", () => ({
  normalizeSkillIds: () => [],
  resolveSelectedSkills: async () => [],
}));
vi.mock("./turn-preflight", async (original) => ({
  ...(await original<typeof import("./turn-preflight")>()),
  // Reads the model profiles; nothing on screen depends on it.
  runTurnPreflights: async () => ({
    selections: {},
    turnState: {},
    messageMetadata: {},
  }),
}));

import { prepareThreadTurn } from "./preparer";

const request = {
  workspaceId: "ws",
  threadId: "thread",
  userId: "user",
  content: "what is this?",
};
const onScreen = {
  viewing: { kind: "source" as const, id: "open" },
  sidePanel: { version: 1 as const, canRead: ["text" as const] },
};
const openSource = {
  context: { kind: "source", id: "open", title: "Open paper" },
  sourceId: "open",
};

beforeEach(() => {
  state.selection = [];
  state.messages = [];
  state.updateSelection.mockReset();
  state.resolveViewing.mockReset().mockResolvedValue(null);
});

test("adds the open source to this turn only", async () => {
  state.selection = ["selected-1", "selected-2"];
  state.resolveViewing.mockResolvedValue(openSource);

  const prepared = await prepareThreadTurn({ ...request, onScreen });

  expect(prepared.sourceIds).toEqual(["selected-1", "selected-2", "open"]);
  expect(state.resolveViewing).toHaveBeenCalledWith({
    workspaceId: "ws",
    userId: "user",
    threadId: "thread",
    viewing: onScreen.viewing,
  });
  // Everything that records or shows the selection leaves it out; a refresh
  // replays `metadata.sourceIds` and would be refused an unselected one.
  expect(prepared.selectedSourceIds).toEqual(["selected-1", "selected-2"]);
  expect(prepared.sourceScope.effectiveSourceIds).toEqual([
    "selected-1",
    "selected-2",
  ]);
  expect(prepared.userMessage.metadata).toMatchObject({
    sourceIds: ["selected-1", "selected-2"],
    effectiveSourceIds: ["selected-1", "selected-2"],
    onScreen,
  });
  expect(prepared.onScreen).toEqual({
    viewing: openSource,
    sidePanel: onScreen.sidePanel,
  });
  expect(state.updateSelection).not.toHaveBeenCalled();
});

test("a turn that reads nothing can read the open source", async () => {
  state.selection = ["selected-1"];
  state.resolveViewing.mockResolvedValue(openSource);
  const prepared = await prepareThreadTurn({
    ...request,
    sourceIds: [],
    onScreen,
  });
  expect(prepared.sourceIds).toEqual(["open"]);
  expect(prepared.selectedSourceIds).toEqual([]);
});

test("an open source that is already selected is not listed twice", async () => {
  state.selection = ["open", "selected-1"];
  state.resolveViewing.mockResolvedValue(openSource);
  const prepared = await prepareThreadTurn({ ...request, onScreen });
  expect(prepared.sourceIds).toEqual(["open", "selected-1"]);
});

test("a preview that cannot be resolved leaves the turn as it was", async () => {
  state.selection = ["selected-1"];
  const prepared = await prepareThreadTurn({ ...request, onScreen });
  expect(prepared.sourceIds).toEqual(["selected-1"]);
  expect(prepared.onScreen).toEqual({
    viewing: null,
    sidePanel: onScreen.sidePanel,
  });
});

test("a turn with nothing on screen stores no on-screen facts", async () => {
  const prepared = await prepareThreadTurn(request);
  expect(prepared.onScreen).toBeNull();
  expect("onScreen" in prepared.userMessage.metadata).toBe(false);
});

test("the turn keeps the on-screen facts that took effect, for its assistant message", async () => {
  state.resolveViewing.mockResolvedValue(openSource);
  const resolved = await prepareThreadTurn({ ...request, onScreen });
  expect(resolved.onScreenRequest).toEqual(onScreen);

  state.resolveViewing.mockResolvedValue(null);
  const unresolved = await prepareThreadTurn({ ...request, onScreen });
  // A preview that did not resolve did not take effect.
  expect(unresolved.onScreenRequest).toEqual({ sidePanel: onScreen.sidePanel });

  expect((await prepareThreadTurn(request)).onScreenRequest).toBeNull();
});

test("a resume carries the page-read binding it was paused with", async () => {
  const recordedPageRead = { bound: true, wants: ["text" as const] };
  const prepared = await prepareThreadTurn({ ...request, recordedPageRead });
  expect(prepared.recordedPageRead).toEqual(recordedPageRead);
  expect((await prepareThreadTurn(request)).recordedPageRead).toBeNull();
});
