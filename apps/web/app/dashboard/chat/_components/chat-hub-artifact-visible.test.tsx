// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import { ChatHubProvider, useArtifactPreviewVisible } from "./chat-hub-context";

const mocks = vi.hoisted(() => ({
  search: "",
  dashboard: { sourcesVisible: true },
  layout: { canDockHub: true, canDockPreview: true },
  desktop: { mode: "inline", inlineVisible: true },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock("../../_components/dashboard-chat-state", () => ({
  useDashboardChatState: () => mocks.dashboard,
}));
vi.mock("../../_components/dashboard-workspace-layout", () => ({
  useWorkspaceLayout: () => ({ setHubDrawerOpen: () => {}, ...mocks.layout }),
}));
vi.mock("./use-desktop-hub-host", () => ({
  useDesktopHubHost: () => mocks.desktop,
}));

beforeEach(() => {
  mocks.search = "";
  mocks.dashboard = { sourcesVisible: true };
  mocks.layout = { canDockHub: true, canDockPreview: true };
  mocks.desktop = { mode: "inline", inlineVisible: true };
});
afterEach(unmountAll);

function Probe({ subagentPanelOpen }: { subagentPanelOpen: boolean }) {
  return (
    <output>{String(useArtifactPreviewVisible(subagentPanelOpen))}</output>
  );
}

async function visible(subagentPanelOpen = false) {
  const { container } = await mountWithIntl(
    <ChatHubProvider>
      <Probe subagentPanelOpen={subagentPanelOpen} />
    </ChatHubProvider>,
  );
  return container.textContent === "true";
}

test("docked beside the chat", async () => {
  expect(await visible()).toBe(true);
});

test("not behind a sub-agent panel, which takes the same place", async () => {
  expect(await visible(true)).toBe(false);
});

test("not with the Hub hidden, closed, or in its own window", async () => {
  mocks.dashboard.sourcesVisible = false;
  expect(await visible()).toBe(false);
  mocks.dashboard.sourcesVisible = true;
  mocks.desktop = { mode: "inline", inlineVisible: false };
  expect(await visible()).toBe(false);
  mocks.desktop = { mode: "detached", inlineVisible: true };
  expect(await visible()).toBe(false);
});

test("not in an embedded thread, which has no panel beside it", async () => {
  mocks.search = "embed=1";
  expect(await visible()).toBe(false);
});

test("in a sheet where it cannot dock, unless the Hub is hidden", async () => {
  mocks.layout = { canDockHub: false, canDockPreview: false };
  expect(await visible()).toBe(true);
  mocks.dashboard.sourcesVisible = false;
  expect(await visible()).toBe(false);
});
