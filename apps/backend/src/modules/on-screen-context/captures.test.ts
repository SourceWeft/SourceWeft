import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
vi.mock("../sources/storage", async () =>
  (await import("../../test/fake-content-storage")).fakeContentStorage(store),
);

import {
  deleteCaptures,
  hasCaptures,
  loadCapture,
  saveCapture,
} from "./captures";

const owner = { workspaceId: "ws-1", threadId: "thread-1", userId: "user-1" };
const body = (text: string) => Buffer.from(JSON.stringify({ text }));

beforeEach(() => {
  store.objects.clear();
});

describe("captures", () => {
  it("stores a capture under the owner's call and loads it back", async () => {
    const { captureId } = await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("hello"),
      contentType: "application/json",
    });
    expect([...store.objects.keys()]).toEqual([
      `workspaces/ws-1/on-screen/thread-1/user-1/call_1/${captureId}`,
    ]);
    const loaded = await loadCapture({
      ...owner,
      captureId,
      maxBytes: 1_000,
    });
    expect(loaded?.body.toString()).toBe(body("hello").toString());
    expect(loaded?.contentType).toBe("application/json");
    expect(
      (
        await loadCapture({
          ...owner,
          toolCallId: "call_1",
          captureId,
          maxBytes: 1_000,
        })
      )?.body.toString(),
    ).toBe(body("hello").toString());
  });

  it("a second save for the same call replaces the first", async () => {
    const first = await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("old"),
      contentType: "application/json",
    });
    const second = await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("new"),
      contentType: "application/json",
    });
    expect(second.captureId).not.toBe(first.captureId);
    expect(store.objects.size).toBe(1);
    expect(
      await loadCapture({ ...owner, captureId: first.captureId, maxBytes: 99 }),
    ).toBeNull();
  });

  it("another user cannot load a capture, nor another call's", async () => {
    const { captureId } = await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("private"),
      contentType: "application/json",
    });
    expect(
      await loadCapture({
        ...owner,
        userId: "user-2",
        captureId,
        maxBytes: 1_000,
      }),
    ).toBeNull();
    expect(
      await loadCapture({
        ...owner,
        threadId: "thread-2",
        captureId,
        maxBytes: 1_000,
      }),
    ).toBeNull();
    expect(
      await loadCapture({
        ...owner,
        toolCallId: "call_2",
        captureId,
        maxBytes: 1_000,
      }),
    ).toBeNull();
  });

  it("refuses ids that could leave their own folder", async () => {
    for (const toolCallId of ["../x", "a/b", "", "x".repeat(300)]) {
      await expect(
        saveCapture({
          ...owner,
          toolCallId,
          body: body("x"),
          contentType: "application/json",
        }),
      ).rejects.toThrow();
    }
    expect(
      await loadCapture({ ...owner, captureId: "../x", maxBytes: 9 }),
    ).toBeNull();
    expect(store.objects.size).toBe(0);
  });

  it("deletes one person's captures, or the whole chat's", async () => {
    await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("a"),
      contentType: "application/json",
    });
    await saveCapture({
      ...owner,
      userId: "user-2",
      toolCallId: "call_2",
      body: body("b"),
      contentType: "application/json",
    });
    await saveCapture({
      ...owner,
      threadId: "thread-other",
      toolCallId: "call_3",
      body: body("c"),
      contentType: "application/json",
    });
    expect(await hasCaptures(owner)).toBe(true);
    await deleteCaptures(owner);
    expect(await hasCaptures(owner)).toBe(false);
    expect(
      await hasCaptures({ workspaceId: "ws-1", threadId: "thread-1" }),
    ).toBe(true);
    await deleteCaptures({ workspaceId: "ws-1", threadId: "thread-1" });
    expect(
      await hasCaptures({ workspaceId: "ws-1", threadId: "thread-1" }),
    ).toBe(false);
    expect([...store.objects.keys()]).toEqual([
      expect.stringContaining("workspaces/ws-1/on-screen/thread-other/"),
    ]);
  });
});
