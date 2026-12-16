// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  available: vi.fn(),
  onFinished: vi.fn(),
  stop: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("../../../lib/desktop-bridge", () => ({
  desktopBridge: { isAvailable: mocks.available },
  desktopDownloads: { onFinished: mocks.onFinished },
}));
import { DesktopDownloadRuntime } from "./desktop-download-runtime";
import { mountWithIntl, unmountAll } from "@/test/react";

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/dashboard/chat");
  mocks.available.mockReturnValue(true);
  mocks.stop.mockResolvedValue(undefined);
  mocks.onFinished.mockResolvedValue(mocks.stop);
});
afterEach(() => unmountAll());

test("says where a saved file went and reports a failed one", async () => {
  await mountWithIntl(<DesktopDownloadRuntime />);
  const finished = mocks.onFinished.mock.calls[0]![0];
  finished({ name: "page.html", success: true });
  expect(mocks.toast.success).toHaveBeenCalledWith(
    "Saved page.html to your Downloads folder",
  );
  finished({ name: "deck.pptx", success: false });
  expect(mocks.toast.error).toHaveBeenCalledWith(
    "Could not download deck.pptx",
  );
  await unmountAll();
  expect(mocks.stop).toHaveBeenCalled();
});

test("stays quiet in a browser and in the secondary windows", async () => {
  mocks.available.mockReturnValue(false);
  await mountWithIntl(<DesktopDownloadRuntime />);
  mocks.available.mockReturnValue(true);
  window.history.replaceState(null, "", "/dashboard/hub-window");
  await mountWithIntl(<DesktopDownloadRuntime />);
  expect(mocks.onFinished).not.toHaveBeenCalled();
});
