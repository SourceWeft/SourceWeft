import { beforeEach, expect, test, vi } from "vitest";

const evaluateMemoryEligibility = vi.fn();
const listMemories = vi.fn();

vi.mock("./eligibility", () => ({ evaluateMemoryEligibility }));
vi.mock("./service", () => ({ listMemories }));

const { loadRuntimeMemories } = await import("./runtime-block");

const turn = {
  userId: "user_1",
  teamId: "team_1",
  workspaceId: "workspace_1",
  threadId: "thread_1",
  unattended: false,
};

const memory = (id: string, scope: "user" | "workspace") => ({
  id,
  scope,
  content: `content of ${id}`,
  origin: "manual",
  locked: true,
});

beforeEach(() => {
  evaluateMemoryEligibility.mockReset();
  listMemories.mockReset();
});

test("an ineligible turn reads no memories at all", async () => {
  evaluateMemoryEligibility.mockResolvedValue({ ok: false, reason: "shared" });

  expect(await loadRuntimeMemories(turn)).toEqual([]);
  expect(listMemories).not.toHaveBeenCalled();
});

test("an eligible turn reads both scopes as the turn's own user", async () => {
  evaluateMemoryEligibility.mockResolvedValue({ ok: true });
  listMemories.mockResolvedValue({
    user: [memory("a", "user")],
    workspace: [memory("b", "workspace")],
  });

  expect(await loadRuntimeMemories(turn)).toEqual([
    { id: "a", scope: "user", content: "content of a" },
    { id: "b", scope: "workspace", content: "content of b" },
  ]);
  expect(evaluateMemoryEligibility).toHaveBeenCalledWith({
    userId: "user_1",
    workspaceId: "workspace_1",
    threadId: "thread_1",
    unattended: false,
  });
  // No `includeDeleted`: forgotten memories stay out.
  expect(listMemories).toHaveBeenCalledWith({
    userId: "user_1",
    teamId: "team_1",
    workspaceId: "workspace_1",
  });
});

test("a failed eligibility check or memory read throws", async () => {
  evaluateMemoryEligibility.mockRejectedValueOnce(new Error("facts down"));
  await expect(loadRuntimeMemories(turn)).rejects.toThrow("facts down");

  evaluateMemoryEligibility.mockResolvedValue({ ok: true });
  listMemories.mockRejectedValue(new Error("list down"));
  await expect(loadRuntimeMemories(turn)).rejects.toThrow("list down");
});
