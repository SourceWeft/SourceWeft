import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { createPreparedThreadTurn } from "../../../../test/prepared-turn";

// buildMemoryAgentToolsForTurn reads the user's `memory.autoExtract` setting
// and passes it to createMemoryAgentTools as the `autoSave` flag. These tests
// stub the memory module, the chat-history tools and the settings service so
// only that wiring is exercised.
const evaluateMemoryEligibility = vi.hoisted(() => vi.fn());
const createMemoryAgentTools = vi.hoisted(() =>
  vi.fn((_context?: unknown, _options?: unknown): unknown[] => []),
);
const createChatHistoryAgentTools = vi.hoisted(() =>
  vi.fn((_context?: unknown): unknown[] => []),
);
const getUserSettings = vi.hoisted(() => vi.fn());

vi.mock("../../../memory", () => ({
  evaluateMemoryEligibility,
  createMemoryAgentTools,
  loadRuntimeMemories: vi.fn(),
}));
vi.mock("../chat-history-tools", () => ({ createChatHistoryAgentTools }));
vi.mock("../../../user-settings", () => ({
  userSettingsService: { getUserSettings },
}));

const { buildMemoryAgentToolsForTurn } = await import("./turn-assembly");

beforeEach(() => {
  evaluateMemoryEligibility.mockReset();
  createMemoryAgentTools.mockReset();
  createMemoryAgentTools.mockReturnValue([]);
  createChatHistoryAgentTools.mockReset();
  createChatHistoryAgentTools.mockReturnValue([]);
  getUserSettings.mockReset();
});

function settings(autoExtract: boolean) {
  return { settings: { memory: { enabled: true, autoExtract } } };
}

test("passes autoSave: true when the user's autoExtract setting is on", async () => {
  evaluateMemoryEligibility.mockResolvedValue({ ok: true });
  getUserSettings.mockResolvedValue(settings(true));

  await buildMemoryAgentToolsForTurn({ prepared: createPreparedThreadTurn() });

  assert.equal(createMemoryAgentTools.mock.calls.length, 1);
  assert.deepEqual(createMemoryAgentTools.mock.calls[0]![1], { autoSave: true });
  assert.deepEqual(getUserSettings.mock.calls[0]![0], { userId: "user_test" });
});

test("passes autoSave: false when the user's autoExtract setting is off", async () => {
  evaluateMemoryEligibility.mockResolvedValue({ ok: true });
  getUserSettings.mockResolvedValue(settings(false));

  await buildMemoryAgentToolsForTurn({ prepared: createPreparedThreadTurn() });

  assert.deepEqual(createMemoryAgentTools.mock.calls[0]![1], {
    autoSave: false,
  });
});

test("an ineligible turn reads no setting and builds no memory tools", async () => {
  evaluateMemoryEligibility.mockResolvedValue({ ok: false, reason: "shared" });

  const tools = await buildMemoryAgentToolsForTurn({
    prepared: createPreparedThreadTurn(),
  });

  assert.deepEqual(tools, []);
  assert.equal(getUserSettings.mock.calls.length, 0);
  assert.equal(createMemoryAgentTools.mock.calls.length, 0);
});
