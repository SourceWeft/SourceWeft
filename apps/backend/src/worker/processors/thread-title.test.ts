import assert from "node:assert/strict";
import type { Job } from "bullmq";
import { beforeEach, expect, test, vi } from "vitest";

/**
 * The automatic thread-title job must do no model work for a suspended user
 * (Issue #783): the thread keeps its title and the job ends as a skip, with no
 * retry, so the title is still generated once the account is restored.
 */

const mocks = vi.hoisted(() => ({
  findThreadRecord: vi.fn(),
  generateThreadTitle: vi.fn(),
  applyGeneratedThreadTitle: vi.fn(),
  buildFallbackThreadTitle: vi.fn(() => "Fallback"),
  isUserSuspended: vi.fn(),
}));

vi.mock("../../modules/threads", () => ({
  findThreadRecord: mocks.findThreadRecord,
  generateThreadTitle: mocks.generateThreadTitle,
  applyGeneratedThreadTitle: mocks.applyGeneratedThreadTitle,
  buildFallbackThreadTitle: mocks.buildFallbackThreadTitle,
}));
vi.mock("../../modules/byok", () => ({ contentByokService: {} }));
vi.mock("../../billing-host/bindings", () => ({ billingRuntime: {} }));
vi.mock("../../modules/user-suspension/store", () => ({
  isUserSuspended: mocks.isUserSuspended,
}));

import { processThreadTitleGenerateJob } from "./thread-title";

const payload = {
  teamId: "team",
  workspaceId: "ws",
  userId: "user",
  threadId: "thread",
  userMessageId: "message",
  expectedTitle: "New chat",
  messageContent: "hello there",
  providerModel: "model",
};

function job(): Job<Record<string, unknown>> {
  return { data: payload, attemptsMade: 0, opts: { attempts: 1 } } as never;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.buildFallbackThreadTitle.mockReturnValue("Fallback");
  mocks.findThreadRecord.mockResolvedValue({ id: "thread", title: "New chat" });
});

test("thread-title-generate does nothing for a suspended user", async () => {
  mocks.isUserSuspended.mockResolvedValue(true);
  const result = await processThreadTitleGenerateJob(job());
  assert.deepEqual(result, {
    status: "skipped",
    threadId: "thread",
    reason: "account-suspended",
  });
  // No model call and no write: the thread keeps its title.
  expect(mocks.generateThreadTitle).not.toHaveBeenCalled();
  expect(mocks.applyGeneratedThreadTitle).not.toHaveBeenCalled();
});

test("an active user's title is generated as before", async () => {
  mocks.isUserSuspended.mockResolvedValue(false);
  mocks.generateThreadTitle.mockResolvedValue("A tidy title");
  mocks.applyGeneratedThreadTitle.mockResolvedValue({ title: "A tidy title" });
  const result = await processThreadTitleGenerateJob(job());
  assert.deepEqual(result, {
    status: "applied",
    threadId: "thread",
    title: "A tidy title",
  });
  expect(mocks.generateThreadTitle).toHaveBeenCalledTimes(1);
});
