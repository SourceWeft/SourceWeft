// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, type Mock, test, vi } from "vitest";
import {
  getPendingWebPages,
  setPendingWebPages,
} from "@/lib/pending-web-pages";
import { getBrowserHost } from "@/lib/browser-host";
import {
  getPageReadKinds,
  getPageTitle,
  pinCurrentPage,
  requestPageRead,
} from "@/lib/on-screen";
import { flush, mountWithIntl, unmountAll } from "@/test/react";
import { Composer } from "../../chat/_components/chat-canvas/composer";
import { CaptureListener } from "./capture-listener";

const EXTENSION = "chrome-extension://abc";
const KEY = "thread:t1";

const mocks = vi.hoisted(() => ({
  parentOrigin: vi.fn(),
  push: vi.fn(),
  requestSave: vi.fn(),
}));
vi.mock("../../../../lib/extension-host", async (original) => ({
  ...(await original<object>()),
  extensionParentOrigin: mocks.parentOrigin,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("./save-source-dialog", () => ({
  requestSaveSource: mocks.requestSave,
}));

let post: Mock<(message: unknown, origin: string) => void>;

beforeEach(() => {
  mocks.parentOrigin.mockReturnValue(EXTENSION);
  mocks.requestSave.mockReturnValue(true);
  post = vi.fn();
  vi.spyOn(window, "postMessage").mockImplementation(post as never);
});
afterEach(async () => {
  await unmountAll();
  setPendingWebPages(KEY, []);
  vi.useRealTimers();
  vi.restoreAllMocks();
  mocks.push.mockReset();
  mocks.requestSave.mockReset();
});

const head = {
  type: "sourceweft:capture",
  version: 1,
  url: "https://example.com/a",
  title: "A",
};
const page = (id: string, text = "body") => ({
  ...head,
  id,
  kind: "page",
  text,
  truncated: false,
});
const shot = (id: string) => ({
  ...head,
  id,
  kind: "screenshot",
  image: "data:image/png;base64,Ynl0ZXM=",
});

async function deliver(
  data: unknown,
  { origin = EXTENSION, source = window as Window | null } = {},
) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
  });
  await flush(3);
}

const results = () =>
  post.mock.calls
    .map(([message]) => message as { type: string })
    .filter((message) => message.type === "sourceweft:capture-result");

const listening = () =>
  post.mock.calls
    .map(([message]) => message as { type: string; listening?: boolean })
    .filter((message) => message.type === "sourceweft:capture-listen")
    .map((message) => message.listening);

async function mountBoth(composer = true) {
  const listener = await mountWithIntl(createElement(CaptureListener));
  const view = composer
    ? await mountWithIntl(createElement(Composer, { webPagesKey: KEY }))
    : null;
  return { listener, view };
}

test("it says when it listens and when it stops, to the extension only", async () => {
  const { listener } = await mountBoth(false);
  expect(post).toHaveBeenCalledWith(
    { type: "sourceweft:capture-listen", version: 1, listening: true },
    EXTENSION,
  );
  await listener.unmount();
  expect(listening()).toEqual([true, false]);
});

test("outside the side panel nothing is heard or said", async () => {
  mocks.parentOrigin.mockReturnValue(null);
  await mountBoth();
  await deliver(page("1"));
  expect(post).not.toHaveBeenCalled();
  expect(getPendingWebPages(KEY)).toEqual([]);
});

test("messages from anyone else are ignored without a receipt", async () => {
  await mountBoth();
  await deliver(page("1"), { origin: "https://evil.example" });
  await deliver(page("2"), { source: null });
  expect(results()).toEqual([]);
  expect(getPendingWebPages(KEY)).toEqual([]);
});

test("a page goes to the open composer, once", async () => {
  await mountBoth();
  await deliver(page("1"));
  await deliver(page("1"));
  expect(getPendingWebPages(KEY).map((each) => each.text)).toEqual(["body"]);
  expect(results()).toEqual([
    { type: "sourceweft:capture-result", version: 1, id: "1", accepted: true },
  ]);
});

test("a message it cannot read is refused by id", async () => {
  await mountBoth();
  await deliver({ ...page("1"), url: "file:///x" });
  expect(results()).toEqual([
    expect.objectContaining({ id: "1", accepted: false, reason: "invalid" }),
  ]);
});

test("a fourth page is refused", async () => {
  await mountBoth();
  for (const id of ["1", "2", "3", "4"]) await deliver(page(id));
  expect(results().at(-1)).toMatchObject({ id: "4", reason: "limit" });
});

test("a screenshot becomes an image attachment, up to eight", async () => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shot");
  const { view } = await mountBoth();
  for (let i = 0; i < 9; i += 1) await deliver(shot(`s${i}`));
  expect(results().slice(0, 8)).toEqual(
    Array.from({ length: 8 }, () =>
      expect.objectContaining({ accepted: true }),
    ),
  );
  expect(results().at(-1)).toMatchObject({ reason: "images_full" });
  expect(view!.container.textContent).toContain("8 images");
});

test("a link opens the save confirmation", async () => {
  await mountBoth(false);
  await deliver({ ...head, id: "1", kind: "link" });
  expect(mocks.requestSave).toHaveBeenCalledWith({
    kind: "link",
    url: "https://example.com/a",
    title: "A",
  });
  expect(results()[0]).toMatchObject({ accepted: true });
});

test("without a composer it opens a new chat and delivers there", async () => {
  await mountBoth(false);
  await deliver(page("1"));
  expect(mocks.push).toHaveBeenCalledWith(
    expect.stringMatching(/^\/dashboard\/chat\?draft=[0-9a-f-]{36}$/),
  );
  expect(results()).toEqual([]);
  await mountWithIntl(createElement(Composer, { webPagesKey: KEY }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(results()[0]).toMatchObject({ accepted: true });
  expect(getPendingWebPages(KEY)).toHaveLength(1);
});

test("a composer that never appears is reported", async () => {
  vi.useFakeTimers();
  await mountBoth(false);
  await deliver(page("1"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_500);
  });
  expect(results()[0]).toMatchObject({
    accepted: false,
    reason: "no_composer",
  });
});

const browserState = {
  type: "sourceweft:browser-state",
  version: 1,
  paired: false,
  deviceId: null,
  access: true,
  connecting: false,
  failed: false,
};

test("the panel's browser state reaches the chat, and connecting is only asked", async () => {
  const { listener } = await mountBoth(false);
  expect(getBrowserHost()).toBeNull();
  await deliver(browserState);
  const host = getBrowserHost();
  expect(host?.state).toEqual(browserState);
  host?.connect();
  expect(post).toHaveBeenCalledWith(
    { type: "sourceweft:browser-connect", version: 1 },
    EXTENSION,
  );
  await listener.unmount();
  expect(getBrowserHost()).toBeNull();
});

test("a malformed or foreign browser state is not taken", async () => {
  await mountBoth(false);
  await deliver({ ...browserState, token: "secret" });
  await deliver(browserState, { origin: "https://evil.example" });
  await deliver(browserState, { source: null });
  expect(getBrowserHost()).toBeNull();
});

const pageMessages = () =>
  post.mock.calls
    .map(([message]) => message as { type: string })
    .filter((message) => message.type.startsWith("sourceweft:page-"));

test("an extension that announces nothing (0.2.2) gets no page messages", async () => {
  await mountBoth(false);
  await deliver({ type: "sourceweft:capture-host", version: 1 });
  expect(getPageReadKinds()).toEqual([]);
  expect(pinCurrentPage()).toBeNull();
  await expect(
    requestPageRead({ pinId: "p", want: "text" }),
  ).resolves.toBeNull();
  expect(pageMessages()).toEqual([]);
});

test("an extension that reads pages is sent pins and reads, and its answers come back", async () => {
  const { listener } = await mountBoth(false);
  await deliver({
    type: "sourceweft:capture-host",
    version: 1,
    pageRead: ["text", "hologram"],
  });
  expect(getPageReadKinds()).toEqual(["text"]);
  const pinId = pinCurrentPage();
  const answer = requestPageRead({ pinId: pinId!, want: "text" });
  const [pin, read] = pageMessages() as Array<Record<string, unknown>>;
  expect(pin).toEqual({ type: "sourceweft:page-pin", version: 1, pinId });
  expect(read).toEqual({
    type: "sourceweft:page-read",
    version: 1,
    id: expect.any(String),
    pinId,
    want: "text",
  });
  // From anyone else it is not taken.
  await deliver(
    {
      type: "sourceweft:page-read-result",
      version: 1,
      id: read!.id,
      status: "declined",
    },
    { origin: "https://evil.example" },
  );
  await deliver({
    type: "sourceweft:page-read-result",
    version: 1,
    id: read!.id,
    status: "blocked",
  });
  await expect(answer).resolves.toMatchObject({ status: "blocked" });
  await listener.unmount();
  expect(getPageReadKinds()).toEqual([]);
  expect(pinCurrentPage()).toBeNull();
});

test("the page title is taken only from the extension that frames the app, and dropped on unmount", async () => {
  const { listener } = await mountBoth(false);
  const titled = (title: string | null) => ({
    type: "sourceweft:page-title",
    version: 1,
    title,
  });
  await deliver(titled("Spoofed"), { origin: "https://evil.example" });
  await deliver(titled("Spoofed"), { source: null });
  expect(getPageTitle()).toBeNull();
  await deliver(titled("Rust ownership explained"));
  expect(getPageTitle()).toBe("Rust ownership explained");
  await listener.unmount();
  expect(getPageTitle()).toBeNull();
});
