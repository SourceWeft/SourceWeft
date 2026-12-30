import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
vi.mock("../sources/storage", async () =>
  (await import("../../test/fake-content-storage")).fakeContentStorage(store),
);
// A chat whose last assistant message waits on one page read, with no run.
vi.mock("../threads/turn/context", () => ({
  resolveThreadTurnContext: async () => ({
    workspace: { id: "ws-1", organizationId: "team-1" },
    thread: { id: "thread-1", createdBy: "user-1" },
    latestAssistantMessage: {
      metadata: {
        toolCalls: [
          {
            id: "call-page",
            status: "approval_requested",
            output: {
              type: "current_page_request",
              schemaVersion: 1,
              id: "page:int:call-page",
              toolCallId: "call-page",
              want: "text",
              reason: "to answer",
            },
          },
        ],
      },
    },
  }),
}));
vi.mock("../threads/durable/repository", () => ({
  findActiveChatThreadRun: async () => null,
}));

import { loadCapture, uploadCaptureForWaitingCall } from "./captures";

const pages = (text: string) => [
  {
    kind: "page" as const,
    url: "https://example.com/a",
    title: "A",
    text,
    truncated: false,
  },
];
const upload = (text: string) =>
  uploadCaptureForWaitingCall({
    workspaceId: "ws-1",
    threadId: "thread-1",
    userId: "user-1",
    toolCallId: "call-page",
    pages: pages(text),
  });
const load = (captureId: string) =>
  loadCapture({
    workspaceId: "ws-1",
    threadId: "thread-1",
    userId: "user-1",
    toolCallId: "call-page",
    captureId,
    maxBytes: 1_000_000,
  });

beforeEach(() => {
  store.objects.clear();
});

describe("uploading what the side panel read", () => {
  it("rejects a second upload for the call while the first waits, keeping the first", async () => {
    // Window A read the page; window B of the same chat reads it again before
    // A's resume lands. A's capture must still be there for A's resume.
    const first = await upload("from window A");
    await expect(upload("from window B")).rejects.toMatchObject({
      statusCode: 409,
      code: "CURRENT_PAGE_NOT_WAITING",
    });
    expect(store.objects.size).toBe(1);
    expect(JSON.parse((await load(first.captureId))!.body.toString())).toEqual(
      pages("from window A"),
    );
  });

  it("never leaves two captures for one call when uploads race", async () => {
    const results = await Promise.allSettled([upload("a"), upload("b")]);
    expect(store.objects.size).toBeLessThanOrEqual(1);
    for (const result of results) {
      if (result.status === "fulfilled") {
        expect(await load(result.value.captureId)).not.toBeNull();
      } else {
        expect(result.reason).toMatchObject({ statusCode: 409 });
      }
    }
  });
});
