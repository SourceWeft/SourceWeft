// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { button, click, mountWithIntl, unmountAll } from "@/test/react";
import { ChatHubProvider, useChatHubContext } from "./chat-hub-context";

const mocks = vi.hoisted(() => ({
  dashboard: { sourcesVisible: true, toggleSourcesVisible: vi.fn() },
  layout: {
    hubDrawerOpen: false,
    setHubDrawerOpen: vi.fn(),
    canDockHub: true,
  },
  desktop: {
    mode: "inline",
    inlineVisible: true,
    open: vi.fn(),
    showInline: vi.fn(),
    saveView: vi.fn(),
    getView: vi.fn(() => ({ artifactId: "a1" })),
  },
}));
vi.mock("../../_components/dashboard-chat-state", () => ({
  useDashboardChatState: () => mocks.dashboard,
}));
vi.mock("../../_components/dashboard-workspace-layout", () => ({
  useWorkspaceLayout: () => mocks.layout,
}));
vi.mock("./use-desktop-hub-host", () => ({
  useDesktopHubHost: () => mocks.desktop,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dashboard.sourcesVisible = true;
  mocks.layout.canDockHub = true;
  mocks.desktop.mode = "inline";
  mocks.desktop.inlineVisible = true;
});
afterEach(unmountAll);

function Probe() {
  const hub = useChatHubContext()!;
  return (
    <>
      <output>{String(hub.addSourceRequested)}</output>
      <button onClick={hub.openAddSource}>open</button>
      <button onClick={hub.clearAddSourceRequest}>handled</button>
    </>
  );
}

async function openAddSource(
  initialValue?: Parameters<typeof ChatHubProvider>[0]["initialValue"],
) {
  const { container } = await mountWithIntl(
    <ChatHubProvider initialValue={initialValue}>
      <Probe />
    </ChatHubProvider>,
  );
  await click(button("open"));
  return () => container.querySelector("output")!.textContent;
}

test("asks a docked Hub that is on screen, and forgets once it is handled", async () => {
  const requested = await openAddSource();
  expect(requested()).toBe("true");
  expect(mocks.dashboard.toggleSourcesVisible).not.toHaveBeenCalled();
  expect(mocks.layout.setHubDrawerOpen).not.toHaveBeenCalled();

  await click(button("handled"));
  expect(requested()).toBe("false");
});

test("brings back a docked Hub that is hidden", async () => {
  mocks.dashboard.sourcesVisible = false;
  mocks.desktop.inlineVisible = false;
  const requested = await openAddSource();
  expect(requested()).toBe("true");
  expect(mocks.desktop.showInline).toHaveBeenCalledOnce();
  expect(mocks.dashboard.toggleSourcesVisible).toHaveBeenCalledOnce();
});

test("opens the drawer where the Hub does not dock", async () => {
  mocks.layout.canDockHub = false;
  const requested = await openAddSource();
  expect(requested()).toBe("true");
  expect(mocks.layout.setHubDrawerOpen).toHaveBeenCalledWith(true);
  expect(mocks.dashboard.toggleSourcesVisible).not.toHaveBeenCalled();
});

test("closes an artifact preview that stands in the Hub's place", async () => {
  const onArtifactPreviewClose = vi.fn();
  await openAddSource({
    previewArtifact: { id: "a1" } as never,
    onArtifactPreviewClose,
  });
  expect(onArtifactPreviewClose).toHaveBeenCalledOnce();
  // Otherwise the saved view opens the same preview again.
  expect(mocks.desktop.saveView).toHaveBeenCalledWith({
    artifactId: undefined,
  });
});

test("only brings forward a Hub that has its own window", async () => {
  mocks.desktop.mode = "detached";
  const requested = await openAddSource();
  expect(mocks.desktop.open).toHaveBeenCalledOnce();
  // Nothing here could handle it: it would pop up when the Hub docks again.
  expect(requested()).toBe("false");
});
