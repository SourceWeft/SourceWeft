// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { click, flush, mountWithIntl, unmountAll } from "@/test/react";
import { requestSaveSource, SaveSourceHost } from "./save-source-dialog";

const save = vi.hoisted(() => vi.fn());
vi.mock("./save-source", () => ({ saveCapturedSource: save }));
vi.mock("../dashboard-chat-state", () => ({
  useDashboardChatState: () => ({
    workspaceId: "w2",
    workspaces: [
      { id: "w1", name: "First" },
      { id: "w2", name: "Second" },
    ],
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const target = {
  kind: "text" as const,
  title: "A page",
  url: "https://example.com/a",
  text: "The body.",
};

beforeEach(() => save.mockReset());
afterEach(unmountAll);

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === name,
  )!;

async function open() {
  await mountWithIntl(createElement(SaveSourceHost));
  let taken = false;
  await act(async () => {
    taken = requestSaveSource(target);
  });
  expect(taken).toBe(true);
}

test("nothing is taken when no host is mounted", () => {
  expect(requestSaveSource(target)).toBe(false);
});

test("it previews, defaults to the current workspace and saves on confirm", async () => {
  save.mockResolvedValue({ ok: true, sourceId: "s1" });
  await open();
  expect(document.body.textContent).toContain("The body.");
  expect(document.querySelector("select")!.value).toBe("w2");
  expect(document.querySelector("input")!.value).toBe("A page");
  expect(save).not.toHaveBeenCalled();
  await click(button("Save"));
  await flush(3);
  expect(save).toHaveBeenCalledWith("w2", target, undefined);
  expect(document.querySelector("select")).toBeNull();
});

test("a failure stays open with its reason and retries the same source", async () => {
  save.mockResolvedValueOnce({
    ok: false,
    code: "PAGES_LIMIT_EXCEEDED",
    sourceId: "s1",
  });
  save.mockResolvedValueOnce({ ok: true, sourceId: "s1" });
  await open();
  await click(button("Save"));
  await flush(3);
  expect(document.body.textContent).toContain("page limit");
  await click(button("Save"));
  await flush(3);
  expect(save).toHaveBeenLastCalledWith("w2", target, { sourceId: "s1" });
});

test("a read-only workspace is explained", async () => {
  save.mockResolvedValue({ ok: false, code: "WORKSPACE_ROLE_REQUIRED" });
  await open();
  await click(button("Save"));
  await flush(3);
  expect(document.body.textContent).toContain("cannot add sources");
});

test("cancel sends nothing", async () => {
  await open();
  await click(button("Cancel"));
  expect(save).not.toHaveBeenCalled();
  expect(document.querySelector("select")).toBeNull();
});
