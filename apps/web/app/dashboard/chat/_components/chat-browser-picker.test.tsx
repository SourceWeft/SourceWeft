// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

// The menu renders its items inline so the test can pick one.
vi.mock("@sourceweft/ui-web/components/ui/dropdown-menu", () => {
  const pass = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    DropdownMenu: pass,
    DropdownMenuTrigger: pass,
    DropdownMenuContent: ({ children }: { children: ReactNode }) =>
      createElement("div", { role: "menu" }, children),
    DropdownMenuLabel: pass,
    DropdownMenuSeparator: () => null,
    DropdownMenuRadioGroup: pass,
    DropdownMenuRadioItem: ({ children }: { children: ReactNode }) =>
      createElement("div", { role: "menuitemradio" }, children),
    DropdownMenuItem: ({
      children,
      onSelect,
      disabled,
    }: {
      children: ReactNode;
      onSelect?: (event: Event) => void;
      disabled?: boolean;
    }) =>
      createElement(
        "button",
        {
          role: "menuitem",
          type: "button",
          disabled,
          onClick: () => onSelect?.(new Event("select")),
        },
        children,
      ),
  };
});

import { mountWithIntl, unmountAll } from "@/test/react";
import { ChatBrowserPicker, type ThisBrowser } from "./chat-browser-picker";

afterEach(async () => {
  await unmountAll();
});

const here = (over: Partial<ThisBrowser> = {}): ThisBrowser => ({
  deviceId: null,
  access: true,
  connecting: false,
  failed: false,
  onConnect: vi.fn(),
  ...over,
});

async function render(thisBrowser: ThisBrowser | null, devices = [] as {
  id: string;
  name: string;
  online: boolean;
}[]) {
  await mountWithIntl(
    createElement(ChatBrowserPicker, {
      devices,
      selectedDeviceId: null,
      onSelect: vi.fn(),
      thisBrowser,
    }),
  );
  return document.body.textContent ?? "";
}

const connectItem = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (item) => /connect/i.test(item.textContent ?? ""),
  );

test("an unpaired browser in the side panel is offered one click to connect", async () => {
  const thisBrowser = here();
  const text = await render(thisBrowser);
  expect(text).toContain("Connect this browser");
  expect(text).toContain("read pages and take screenshots");
  connectItem()!.click();
  expect(thisBrowser.onConnect).toHaveBeenCalledTimes(1);
});

test("while connecting the item waits, and a failure says so", async () => {
  await render(here({ connecting: true }));
  expect(connectItem()!.disabled).toBe(true);
  expect(document.body.textContent).toContain("Connecting");
  await unmountAll();
  expect(await render(here({ failed: true }))).toContain("Couldn't connect");
});

test("a paired browser is named as this one, and lost access points to the panel", async () => {
  const devices = [{ id: "device-1", name: "Chrome (macOS)", online: true }];
  const text = await render(here({ deviceId: "device-1" }), devices);
  expect(connectItem()).toBeUndefined();
  expect(text).toContain("This browser");
  expect(text).not.toContain("Restore access");
  await unmountAll();
  expect(
    await render(here({ deviceId: "device-1", access: false }), devices),
  ).toContain("Restore access");
});

test("outside the side panel nothing about this browser is shown", async () => {
  const text = await render(null, [
    { id: "device-1", name: "Chrome (macOS)", online: true },
  ]);
  expect(connectItem()).toBeUndefined();
  expect(text).not.toContain("This browser");
});
