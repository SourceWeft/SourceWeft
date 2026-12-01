// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { button, click, flush, mountWithIntl, unmountAll } from "@/test/react";

const client = vi.hoisted(() => ({ list: vi.fn(), revoke: vi.fn() }));
vi.mock("../../../../lib/sdk", () => ({ browserDevicesClient: client }));

import { BrowserDevicesPanel } from "./browser-devices-panel";

const device = (id: string, name: string, online: boolean) => ({
  id,
  name,
  online,
  createdAt: "2026-12-01T00:00:00.000Z",
});

beforeEach(() => {
  client.list.mockReset().mockResolvedValue({
    devices: [device("a", "Work laptop", true), device("b", "Home", false)],
  });
  client.revoke.mockReset().mockResolvedValue({ revoked: true });
});
afterEach(unmountAll);

test("lists browsers and removes the one that is disconnected", async () => {
  const { container } = await mountWithIntl(<BrowserDevicesPanel />);
  await flush(5);
  const rows = [...container.querySelectorAll("li")];
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Work laptop"),
    expect.stringContaining("Home"),
  ]);
  expect(rows[0]!.textContent).toContain("Online");
  expect(rows[1]!.textContent).toContain("Offline");

  await click(button("Disconnect", rows[0]!));
  await flush(5);
  expect(client.revoke).toHaveBeenCalledExactlyOnceWith("a");
  expect(container.textContent).not.toContain("Work laptop");
  expect(container.textContent).toContain("Home");
});

test("a failed disconnect keeps the browser and says so", async () => {
  client.revoke.mockRejectedValue(new Error("boom"));
  const { container } = await mountWithIntl(<BrowserDevicesPanel />);
  await flush(5);
  await click(button("Disconnect", container));
  await flush(5);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).toContain("Work laptop");
});

test("says when there are none, and when the list cannot be loaded", async () => {
  client.list.mockResolvedValueOnce({ devices: [] });
  const empty = await mountWithIntl(<BrowserDevicesPanel />);
  await flush(5);
  expect(empty.container.textContent).toContain("No browsers are connected");

  client.list.mockRejectedValueOnce(new Error("boom"));
  const failed = await mountWithIntl(<BrowserDevicesPanel />);
  await flush(5);
  expect(failed.container.querySelector('[role="alert"]')).not.toBeNull();
  expect(failed.container.textContent).not.toContain(
    "No browsers are connected",
  );
});
