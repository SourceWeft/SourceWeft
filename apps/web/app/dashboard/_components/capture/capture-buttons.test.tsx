// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, type Mock, test, vi } from "vitest";
import { click, flush, mountWithIntl, unmountAll } from "@/test/react";
import { Composer } from "../../chat/_components/chat-canvas/composer";
import { CaptureListener } from "./capture-listener";

const EXTENSION = "chrome-extension://abc";
const mocks = vi.hoisted(() => ({ parentOrigin: vi.fn() }));
vi.mock("../../../../lib/extension-host", async (original) => ({
  ...(await original<object>()),
  extensionParentOrigin: mocks.parentOrigin,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("./save-source-dialog", () => ({ requestSaveSource: vi.fn() }));

let post: Mock<(message: unknown, origin: string) => void>;
beforeEach(() => {
  mocks.parentOrigin.mockReturnValue(EXTENSION);
  post = vi.fn();
  vi.spyOn(window, "postMessage").mockImplementation(post as never);
});
afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

const button = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll("button")].find(
    (each) => each.textContent === name,
  );

async function hostSays(origin = EXTENSION) {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "sourceweft:capture-host", version: 1 },
        origin,
        source: window,
      }),
    );
  });
  await flush(2);
}

async function mountBoth() {
  const listener = await mountWithIntl(createElement(CaptureListener));
  const view = await mountWithIntl(
    createElement(Composer, { webPagesKey: "thread:t1" }),
  );
  return { listener, view };
}

test("the buttons appear only once the extension offers capture", async () => {
  const { view } = await mountBoth();
  expect(button(view.container, "Read page")).toBeUndefined();
  await hostSays("https://evil.example");
  expect(button(view.container, "Read page")).toBeUndefined();
  await hostSays();
  expect(button(view.container, "Read page")).toBeDefined();
  expect(button(view.container, "Screenshot")).toBeDefined();
});

test("a click asks the extension, and only the extension", async () => {
  const { view } = await mountBoth();
  await hostSays();
  post.mockClear();
  await click(button(view.container, "Read page")!);
  await click(button(view.container, "Screenshot")!);
  expect(post.mock.calls).toEqual([
    [
      { type: "sourceweft:capture-request", version: 1, action: "read" },
      EXTENSION,
    ],
    [
      { type: "sourceweft:capture-request", version: 1, action: "screenshot" },
      EXTENSION,
    ],
  ]);
});

test("the buttons go when the listener does", async () => {
  const { listener, view } = await mountBoth();
  await hostSays();
  await act(async () => {
    await listener.unmount();
  });
  expect(button(view.container, "Read page")).toBeUndefined();
});

test("the buttons show their text, not only an icon", async () => {
  const { view } = await mountBoth();
  await hostSays();
  for (const name of ["Read page", "Screenshot"]) {
    const label = [
      ...button(view.container, name)!.querySelectorAll("span"),
    ].find((span) => span.textContent === name);
    expect(label?.className ?? "").not.toContain("sr-only");
  }
});
