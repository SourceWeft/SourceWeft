// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountWithIntl, unmountAll, click, button, flush } from "@/test/react";

const host = vi.hoisted(() => ({
  available: false,
  platform: "macos",
  fail: false,
  billing: true,
  listBrowsers: vi.fn(),
}));
vi.mock("../../../lib/sdk", () => ({
  browserDevicesClient: { list: host.listBrowsers },
}));
vi.mock("../../../lib/desktop-bridge", () => ({
  desktopBridge: {
    isAvailable: () => host.available,
    info: async () => {
      if (host.fail) throw new Error("IPC unavailable");
      return { isDesktop: true, platform: host.platform };
    },
  },
}));
vi.mock("../../../lib/billing-edition/capabilities", () => ({
  useBillingAvailable: () => host.billing,
  useBillingTabAllowed: () => true,
  useTeamCreationAvailable: () => true,
}));
vi.mock("../../../lib/local-host-session", () => ({
  disconnectLocalHostSession: vi.fn(),
}));
vi.mock("../../../lib/auth-client", () => ({ authClient: {} }));
vi.mock("@better-auth-ui/react", () => ({
  useAuthenticate: () => ({ data: { user: { name: "Test User" } } }),
}));
vi.mock("./dashboard-team-selector-shared", () => ({
  DashboardTeamDisplay: () => null,
  useDashboardTeamSelector: () => ({
    activeOrg: null,
    currentItem: null,
    items: [],
    orgList: [],
    switchTeam: vi.fn(),
    user: {},
  }),
}));
vi.mock("./dashboard-shortcuts", () => ({
  dispatchDashboardShortcutsOpen: vi.fn(),
}));
vi.mock("@sourceweft/ui-web/components/ui/sidebar", () => ({
  useSidebar: () => ({ isMobile: false }),
  SidebarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
// Keep menu actions mounted; exercise actual entry handlers and shared dialog.
vi.mock("@sourceweft/ui-web/components/ui/dropdown-menu", () => {
  const Wrap = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    ...Object.fromEntries(
      [
        "DropdownMenu",
        "DropdownMenuContent",
        "DropdownMenuGroup",
        "DropdownMenuLabel",
        "DropdownMenuSub",
        "DropdownMenuSubContent",
        "DropdownMenuSubTrigger",
        "DropdownMenuTrigger",
      ].map((name) => [name, Wrap]),
    ),
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({
      children,
      onClick,
    }: {
      children: ReactNode;
      onClick: () => void;
    }) => <button onClick={onClick}>{children}</button>,
  };
});
vi.mock("./dashboard-settings-center/account-panel", () => ({
  AccountPanel: () => <h2>Profile content</h2>,
}));
vi.mock("./dashboard-settings-center/about-panel", () => ({
  AboutPanel: () => <h2>About content</h2>,
}));
vi.mock("./dashboard-settings-center/local-host-panel", () => ({
  LocalHostPanel: () => <h2>Local computer content</h2>,
}));
vi.mock("./dashboard-settings-center/team-panel", () => ({
  TeamPanel: () => null,
}));
vi.mock("./dashboard-settings-center/browser-devices-panel", () => ({
  BrowserDevicesPanel: () => <h2>Browsers content</h2>,
}));
vi.mock("./dashboard-settings-center/billing-panel", () => ({
  BillingPanel: () => null,
}));
vi.mock("./dashboard-settings-center/usage-panel", () => ({
  UsagePanel: () => null,
}));
vi.mock("./dashboard-settings-center/trust-rules-panel", () => ({
  TrustRulesPanel: () => null,
}));
vi.mock("./dashboard-settings-center/memory-panel", () => ({
  MemoryPanel: () => null,
}));
vi.mock("./dashboard-settings-center-modal", async () => ({
  DashboardSettingsCenterModal: (
    await import("./dashboard-settings-center/settings-center-shell")
  ).DashboardSettingsCenterModal,
}));

import { DashboardAccountMenu } from "./dashboard-account-menu";
import { DashboardSettingsCenterModal } from "./dashboard-settings-center/settings-center-shell";
import { requestDashboardSettings } from "./dashboard-settings-open";

beforeEach(() => {
  host.available = false;
  host.platform = "macos";
  host.fail = false;
  host.billing = true;
  host.listBrowsers.mockReset().mockResolvedValue({ devices: [] });
});
afterEach(unmountAll);
async function settings() {
  await mountWithIntl(
    createElement(DashboardSettingsCenterModal, {
      open: true,
      onOpenChange: () => {},
      initials: "TU",
      initialTab: "account",
    }),
  );
  return document.querySelector('[role="dialog"]')!;
}

test("Web uses Settings for the center entry, keeps Profile as a panel, and has no gear", async () => {
  const { container } = await mountWithIntl(<DashboardAccountMenu />);
  expect(container.querySelector('button[aria-label="Settings"]')).toBeNull();
  expect(button("Settings", container)).toBeTruthy();
  expect(button("Profile", container)).toBeUndefined();
  await click(button("Settings", container));
  await flush(10);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Profile content",
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
    "Desktop app",
  );
});

test("desktop gear and account menu reuse a single settings dialog", async () => {
  host.available = true;
  const { container } = await mountWithIntl(<DashboardAccountMenu expanded />);
  const gear = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Settings"]',
  )!;
  expect(gear).toBeTruthy();
  await click(gear);
  await flush(10);
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Desktop app",
  );
  await click(
    document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!,
  );
  const menuEntry = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Settings" && !b.hasAttribute("aria-label"),
  )!;
  await click(menuEntry);
  await flush(10);
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

test.each(["macos", "windows", "linux"])(
  "%s groups desktop settings with local access",
  async (platform) => {
    host.available = true;
    host.platform = platform;
    const dialog = await settings();
    expect(dialog.textContent).toContain("Account & workspace");
    expect(dialog.textContent).toContain("Desktop app");
    expect(Boolean(button("This computer", dialog))).toBe(true);
    await click(button("About", dialog));
    expect(dialog.textContent).toContain("About content");
    await click(button("This computer", dialog));
    expect(dialog.textContent).toContain("Local computer content");
  },
);

const oneBrowser = { devices: [{ id: "b", name: "Laptop" }] };

test("an account with a connected browser gets the Browsers entry", async () => {
  host.listBrowsers.mockResolvedValue(oneBrowser);
  const dialog = await settings();
  await flush(5);
  await click(button("Browsers", dialog));
  expect(dialog.textContent).toContain("Browsers content");
});

test.each([
  [
    "no connected browser",
    () => host.listBrowsers.mockResolvedValue({ devices: [] }),
  ],
  [
    "a failed listing",
    () => host.listBrowsers.mockRejectedValue(new Error("404")),
  ],
])("%s hides the Browsers entry", async (_name, arrange) => {
  arrange();
  const dialog = await settings();
  await flush(5);
  expect(host.listBrowsers).toHaveBeenCalled();
  expect(button("Browsers", dialog)).toBeUndefined();
  expect(button("About", dialog)).toBeTruthy();
});

async function openOnBrowsers() {
  await mountWithIntl(
    createElement(DashboardSettingsCenterModal, {
      open: true,
      onOpenChange: () => {},
      initials: "TU",
      initialTab: "browsers",
    }),
  );
  await flush(5);
  return document.querySelector('[role="dialog"]')!;
}

test("a direct link to Browsers with none falls back to Profile", async () => {
  const dialog = await openOnBrowsers();
  expect(dialog.textContent).toContain("Profile content");
  expect(dialog.textContent).not.toContain("Browsers content");
});

test("a direct link to Browsers opens it when one is connected", async () => {
  host.listBrowsers.mockResolvedValue(oneBrowser);
  const dialog = await openOnBrowsers();
  expect(dialog.textContent).toContain("Browsers content");
});

test("Web retains About and core edition hides billing sections", async () => {
  host.billing = false;
  const dialog = await settings();
  expect(button("About", dialog)).toBeTruthy();
  expect(button("Billing", dialog)).toBeUndefined();
  expect(button("Usage", dialog)).toBeUndefined();
  expect(button("This computer", dialog)).toBeUndefined();
});

test("failed desktop discovery never exposes a local-computer panel", async () => {
  host.available = true;
  host.fail = true;
  const dialog = await settings();
  expect(button("This computer", dialog)).toBeUndefined();
  expect(button("About", dialog)).toBeTruthy();
});

test("a request from elsewhere on the page opens Settings on the requested section, once", async () => {
  host.available = true;
  expect(requestDashboardSettings("local")).toBe(false);
  // The account menu can be mounted twice; one request must open one dialog.
  await mountWithIntl(<DashboardAccountMenu />);
  await mountWithIntl(<DashboardAccountMenu expanded />);
  let taken = false;
  await act(async () => {
    taken = requestDashboardSettings("local");
  });
  await flush(10);
  expect(taken).toBe(true);
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Local computer content",
  );
});
