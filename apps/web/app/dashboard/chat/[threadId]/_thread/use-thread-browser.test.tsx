// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  browserDevicesClient: {
    list: vi.fn(),
    getThreadBrowser: vi.fn(),
    setThreadBrowser: vi.fn(),
  },
}));
vi.mock("../../../../../lib/sdk", () => sdk);
const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { type BrowserHost, setBrowserHost } from "@/lib/browser-host";
import { flush, mountWithIntl, unmountAll } from "@/test/react";
import { useThreadBrowser } from "./use-thread-browser";

type Result = ReturnType<typeof useThreadBrowser>;
let latest: Result = null;
function Probe({ eligible }: { eligible: boolean }) {
  latest = useThreadBrowser({ eligible, threadId: "t1" });
  return null;
}

const device = { id: "device-1", name: "Chrome (macOS)", online: true };
const state = (over: Partial<BrowserHost["state"]> = {}) =>
  ({
    type: "sourceweft:browser-state",
    version: 1,
    paired: false,
    deviceId: null,
    access: true,
    connecting: false,
    failed: false,
    ...over,
  }) as BrowserHost["state"];

let connect: ReturnType<typeof vi.fn<() => void>>;
async function report(over: Partial<BrowserHost["state"]> = {}) {
  await act(async () => setBrowserHost({ state: state(over), connect }));
  await flush(3);
}

beforeEach(() => {
  connect = vi.fn<() => void>();
  sdk.browserDevicesClient.list.mockResolvedValue({ devices: [] });
  sdk.browserDevicesClient.getThreadBrowser.mockResolvedValue({
    browser: null,
  });
  sdk.browserDevicesClient.setThreadBrowser.mockImplementation(
    async (_thread: string, { deviceId }: { deviceId: string | null }) => ({
      browser: deviceId ? { deviceId } : null,
    }),
  );
});
afterEach(async () => {
  await unmountAll();
  setBrowserHost(null);
  latest = null;
  vi.clearAllMocks();
});

async function mount(eligible = true) {
  await mountWithIntl(createElement(Probe, { eligible }));
  await flush(3);
}

test("outside the side panel the picker needs a connected browser", async () => {
  await mount();
  expect(latest).toBeNull();
  sdk.browserDevicesClient.list.mockResolvedValue({ devices: [device] });
  await unmountAll();
  await mount();
  expect(latest?.devices).toEqual([device]);
  expect(latest?.thisBrowser).toBeNull();
});

test("in the side panel the picker shows even before any browser is paired", async () => {
  await report();
  await mount();
  expect(latest?.devices).toEqual([]);
  expect(latest?.thisBrowser?.deviceId).toBeNull();
});

test("a chat that is not eligible shows nothing, even in the side panel", async () => {
  await report();
  await mount(false);
  expect(latest).toBeNull();
  expect(sdk.browserDevicesClient.list).not.toHaveBeenCalled();
});

test("connecting from this chat pairs, then picks this browser for it", async () => {
  await report();
  await mount();
  await act(async () => latest!.thisBrowser!.onConnect());
  expect(connect).toHaveBeenCalledTimes(1);
  await report({ connecting: true });
  sdk.browserDevicesClient.list.mockResolvedValue({ devices: [device] });
  await report({ paired: true, deviceId: "device-1" });
  expect(sdk.browserDevicesClient.setThreadBrowser).toHaveBeenCalledWith(
    "t1",
    { deviceId: "device-1" },
  );
  expect(latest?.selectedDeviceId).toBe("device-1");
  expect(latest?.devices).toEqual([device]);
});

test("a browser paired elsewhere is not picked for this chat on its own", async () => {
  await report();
  await mount();
  await report({ paired: true, deviceId: "device-1" });
  expect(sdk.browserDevicesClient.setThreadBrowser).not.toHaveBeenCalled();
});

test("after a failed connection a later pairing does not pick it either", async () => {
  await report();
  await mount();
  await act(async () => latest!.thisBrowser!.onConnect());
  await report({ failed: true });
  expect(latest?.thisBrowser?.failed).toBe(true);
  await report({ paired: true, deviceId: "device-1" });
  expect(sdk.browserDevicesClient.setThreadBrowser).not.toHaveBeenCalled();
});
