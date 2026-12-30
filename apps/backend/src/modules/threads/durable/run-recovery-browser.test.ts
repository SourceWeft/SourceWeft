import { beforeEach, expect, test, vi } from "vitest";

// Spy the browser-run end so no real gateway call is attempted (Issue #810, I5).
const endBrowserRunForThread = vi.fn(async () => {});
vi.mock("../../browser/turn", () => ({ endBrowserRunForThread }));
const deleteCaptures = vi.fn(async (_scope: unknown) => {});
vi.mock("../../on-screen-context/captures", () => ({ deleteCaptures }));
// The sandbox-lease release on a terminal run is irrelevant here and must not
// reach a real provider.
vi.mock("../agent/sandbox-service/service", () => ({
  agentSandboxService: { releaseThreadSandboxLease: vi.fn(async () => {}) },
}));

const { failStaleActiveRunWithDependencies, forceCancelStoppedRun } =
  await import("./run-recovery");
import type { ChatThreadRunRecord } from "./types";

function makeRun(
  overrides: Partial<ChatThreadRunRecord> = {},
): ChatThreadRunRecord {
  return {
    id: "run-1",
    teamId: "team-1",
    workspaceId: "workspace-1",
    threadId: "thread-browser-1",
    userId: "user-1",
    userMessageId: "user-message-1",
    assistantMessageId: "assistant-1",
    idempotencyKey: "run-key",
    mode: "send",
    jobId: "job-1",
    streamKey: "stream-1",
    status: "running",
    eventOffset: 1,
    requestJson: {},
    snapshotJson: {},
    errorCode: null,
    errorMessage: null,
    startedAt: "2026-08-28T00:00:00.000Z",
    heartbeatAt: "2026-08-28T00:00:00.000Z",
    finishedAt: null,
    consumedCredits: null,
    createdAt: "2026-08-28T00:00:00.000Z",
    updatedAt: "2026-08-28T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  endBrowserRunForThread.mockClear();
  deleteCaptures.mockClear();
});

test("stale-run recovery tells the bound browser the run is over", async () => {
  const run = makeRun();
  await failStaleActiveRunWithDependencies(run, {
    appendEvent: async () => 0,
    finishRun: async () => ({ ...run, status: "failed" as const }),
    updateAssistantMetadata: async () => null,
    findRunById: async () => run,
    releaseLease: async () => {},
  });
  expect(endBrowserRunForThread).toHaveBeenCalledWith("thread-browser-1");
});

test("a user stop/cancel of a parked run tells the bound browser the run is over", async () => {
  const run = makeRun({ status: "waiting_for_approval" });
  await forceCancelStoppedRun(run, {
    appendEvent: async () => 0,
    // Non-terminal before cancel (so the cancel proceeds rather than short-
    // circuiting), terminal would end the metadata branch — the lease/browser
    // cleanup runs in the finally regardless.
    findRunById: async () => run,
    finishRun: async () => ({ ...run, status: "cancelled" as const }),
    updateAssistantMetadata: async () => null,
  });
  expect(endBrowserRunForThread).toHaveBeenCalledWith("thread-browser-1");
});

test("stale-run recovery and a stop of a parked run delete the chat's page captures", async () => {
  const run = makeRun({ status: "waiting_for_approval" });
  await failStaleActiveRunWithDependencies(makeRun(), {
    appendEvent: async () => 0,
    finishRun: async () => ({ ...run, status: "failed" as const }),
    updateAssistantMetadata: async () => null,
    findRunById: async () => run,
    releaseLease: async () => {},
  });
  await forceCancelStoppedRun(run, {
    appendEvent: async () => 0,
    findRunById: async () => run,
    finishRun: async () => ({ ...run, status: "cancelled" as const }),
    updateAssistantMetadata: async () => null,
  });
  expect(deleteCaptures.mock.calls).toEqual([
    [{ workspaceId: "workspace-1", threadId: "thread-browser-1" }],
    [{ workspaceId: "workspace-1", threadId: "thread-browser-1" }],
  ]);
});
