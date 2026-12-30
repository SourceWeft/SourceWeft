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
  takeCapture,
} from "./captures";

const owner = { workspaceId: "ws-1", threadId: "thread-1", userId: "user-1" };
const body = (text: string) => Buffer.from(JSON.stringify({ text }));
const segment = (toolCallId: string) =>
  Buffer.from(toolCallId).toString("base64url");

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
      `workspaces/ws-1/on-screen/thread-1/user-1/${segment("call_1")}/${captureId}`,
    ]);
    const loaded = await loadCapture({
      ...owner,
      toolCallId: "call_1",
      captureId,
      maxBytes: 1_000,
    });
    expect(loaded?.body.toString()).toBe(body("hello").toString());
    expect(loaded?.contentType).toBe("application/json");
  });

  it("a call id with any characters is stored under its own folder", async () => {
    for (const toolCallId of ["call|1/../x", "a/b", "../x", "x".repeat(200)]) {
      const { captureId } = await saveCapture({
        ...owner,
        toolCallId,
        body: body(toolCallId),
        contentType: "application/json",
      });
      const key = [...store.objects.keys()].find((k) => k.endsWith(captureId));
      expect(key).toBe(
        `workspaces/ws-1/on-screen/thread-1/user-1/${segment(toolCallId)}/${captureId}`,
      );
      expect(
        (
          await loadCapture({ ...owner, toolCallId, captureId, maxBytes: 999 })
        )?.body.toString(),
      ).toBe(body(toolCallId).toString());
    }
  });

  it("taking a capture reads it once", async () => {
    const { captureId } = await saveCapture({
      ...owner,
      toolCallId: "call_1",
      body: body("once"),
      contentType: "application/json",
    });
    const take = () =>
      takeCapture({ ...owner, toolCallId: "call_1", captureId, maxBytes: 999 });
    expect((await take())?.body.toString()).toBe(body("once").toString());
    expect(await take()).toBeNull();
    expect(store.objects.size).toBe(0);
  });

  it("a second save for the same call is kept beside the first, and one take clears both", async () => {
    // The upload endpoint keeps a call to one capture; saving never deletes.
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
    expect(store.objects.size).toBe(2);
    expect(
      (
        await takeCapture({
          ...owner,
          toolCallId: "call_1",
          captureId: first.captureId,
          maxBytes: 99,
        })
      )?.body.toString(),
    ).toBe(body("old").toString());
    expect(store.objects.size).toBe(0);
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
        toolCallId: "call_1",
        captureId,
        maxBytes: 1_000,
      }),
    ).toBeNull();
    expect(
      await loadCapture({
        ...owner,
        threadId: "thread-2",
        toolCallId: "call_1",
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

  it("refuses ids it cannot place, and reads unsafe capture ids as absent", async () => {
    for (const toolCallId of ["", "x".repeat(201)]) {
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
      await loadCapture({
        ...owner,
        toolCallId: "call_1",
        captureId: "../x",
        maxBytes: 9,
      }),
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
