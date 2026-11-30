// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { flush, mountWithIntl, unmountAll } from "@/test/react";

const WORKSPACE = { id: "ws-1", name: "My Workspace" };

const auth = vi.hoisted(() => ({
  activeOrg: { id: "org-1", name: "Acme" },
  organizations: [] as Array<{ id: string }>,
}));
const sdk = vi.hoisted(() => ({
  getChatBootstrap: vi.fn(),
  listThreads: vi.fn(),
  renameThread: vi.fn(),
  pinThread: vi.fn(),
  unpinThread: vi.fn(),
  setThreadMemory: vi.fn(),
}));

vi.mock("../../../lib/auth-client", () => ({
  authClient: {
    useActiveOrganization: () => ({ data: auth.activeOrg }),
    useListOrganizations: () => ({ data: auth.organizations }),
    organization: { setActive: vi.fn() },
  },
}));
vi.mock("../../../lib/sdk", () => ({
  contentClient: {
    listThreads: sdk.listThreads,
    renameThread: sdk.renameThread,
    pinThread: sdk.pinThread,
    unpinThread: sdk.unpinThread,
    setThreadMemory: sdk.setThreadMemory,
  },
  dashboardClient: { getChatBootstrap: sdk.getChatBootstrap },
  workspaceClient: {},
}));
vi.mock("../../../lib/analytics-events", () => ({
  trackWorkspaceCreated: vi.fn(),
}));

import {
  DashboardChatStateProvider,
  useDashboardChatState,
  type DashboardChatState,
} from "./dashboard-chat-state";

function thread(
  id: string,
  lastMessageAt: string,
  visibility: "private" | "workspace" = "private",
) {
  return {
    id,
    title: id,
    visibility,
    createdAt: lastMessageAt,
    updatedAt: lastMessageAt,
    lastMessageAt,
    sourceCount: 0,
    parentThreadId: null,
  };
}

let state: DashboardChatState;
function Capture() {
  state = useDashboardChatState();
  return null;
}

async function loadDashboard() {
  await mountWithIntl(
    <DashboardChatStateProvider>
      <Capture />
    </DashboardChatStateProvider>,
  );
  await flush(4);
}

async function run(action: () => Promise<unknown>) {
  await act(async () => {
    await action();
  });
  await flush(2);
}

const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);

beforeEach(() => {
  sdk.getChatBootstrap.mockReset().mockResolvedValue({
    authenticated: true,
    activeOrganizationId: "org-1",
    activeOrganizationName: "Acme",
    workspaces: [WORKSPACE],
    activeWorkspace: WORKSPACE,
    privateChats: {
      items: [
        thread("newest", "2026-11-03T00:00:00.000Z"),
        thread("middle", "2026-11-02T00:00:00.000Z"),
      ],
      nextCursor: null,
    },
    pinnedChats: {
      items: [
        thread("pinned-team", "2026-10-01T00:00:00.000Z", "workspace"),
        thread("pinned-mine", "2026-11-02T12:00:00.000Z"),
      ],
      nextCursor: null,
    },
    initialChatPreferences: {
      thinking: { mode: "auto", effort: "medium" },
      webAccess: true,
      composerOptions: {},
    },
    modelCatalog: null,
    cacheHints: null,
    warnings: [],
  });
  sdk.listThreads.mockReset();
  sdk.renameThread
    .mockReset()
    .mockImplementation(
      async (_ws: string, threadId: string, input: { title: string }) => ({
        threadId,
        title: input.title.trim(),
      }),
    );
  sdk.pinThread
    .mockReset()
    .mockImplementation(async (_ws: string, threadId: string) => ({
      threadId,
      pinned: true,
    }));
  sdk.unpinThread
    .mockReset()
    .mockImplementation(async (_ws: string, threadId: string) => ({
      threadId,
      pinned: false,
    }));
  sdk.setThreadMemory
    .mockReset()
    .mockImplementation(
      async (_ws: string, threadId: string, enabled: boolean) => ({
        threadId,
        enabled,
      }),
    );
});
afterEach(unmountAll);

test("bootstrap pins sit in their own bucket in activity order, listed in pin order", async () => {
  await loadDashboard();

  expect(state.pinnedChatIds).toEqual(["pinned-team", "pinned-mine"]);
  expect(ids(state.privateChats)).toEqual(["newest", "pinned-mine", "middle"]);
  expect(ids(state.sharedChats)).toEqual(["pinned-team"]);
});

test("pinning puts a chat first in the pinned list and unpinning removes it", async () => {
  await loadDashboard();

  await run(() => state.pinChat("middle"));
  expect(sdk.pinThread).toHaveBeenCalledWith("ws-1", "middle");
  expect(state.pinnedChatIds).toEqual(["middle", "pinned-team", "pinned-mine"]);

  // Pinning again moves it to the front without duplicating it.
  await run(() => state.pinChat("pinned-mine"));
  expect(state.pinnedChatIds).toEqual(["pinned-mine", "middle", "pinned-team"]);

  await run(() => state.unpinChat("middle"));
  expect(sdk.unpinThread).toHaveBeenCalledWith("ws-1", "middle");
  expect(state.pinnedChatIds).toEqual(["pinned-mine", "pinned-team"]);
  // The chat itself never left its bucket.
  expect(ids(state.privateChats)).toContain("middle");
});

test("a failed pin leaves the pinned list unchanged", async () => {
  sdk.pinThread.mockRejectedValueOnce(new Error("offline"));
  await loadDashboard();

  let failure: unknown;
  await run(() =>
    state.pinChat("middle").catch((error: unknown) => {
      failure = error;
    }),
  );
  expect(failure).toBeInstanceOf(Error);
  expect(state.pinnedChatIds).toEqual(["pinned-team", "pinned-mine"]);
});

test("rename saves on the server and updates the title in place", async () => {
  await loadDashboard();

  await run(() => state.renameChat("middle", "  Budget notes  "));
  expect(sdk.renameThread).toHaveBeenCalledWith("ws-1", "middle", {
    title: "  Budget notes  ",
  });
  expect(state.privateChats.find((chat) => chat.id === "middle")?.title).toBe(
    "Budget notes",
  );
  // Renaming is not activity: the order is unchanged.
  expect(ids(state.privateChats)).toEqual(["newest", "pinned-mine", "middle"]);
});

test("a failed rename keeps the old title", async () => {
  sdk.renameThread.mockRejectedValueOnce(new Error("offline"));
  await loadDashboard();

  let failure: unknown;
  await run(() =>
    state.renameChat("middle", "New name").catch((error: unknown) => {
      failure = error;
    }),
  );
  expect(failure).toBeInstanceOf(Error);
  expect(state.privateChats.find((chat) => chat.id === "middle")?.title).toBe(
    "middle",
  );
});

// I1: one shared action records the value in the shared overrides map (so the
// sidebar menu, the sidebar search results and the chat header read the same
// value) and writes it to the server.
test("toggling memory records it in the shared overrides and on the server", async () => {
  await loadDashboard();

  await run(() => state.setThreadMemoryEnabled("middle", false));
  expect(sdk.setThreadMemory).toHaveBeenCalledWith("ws-1", "middle", false);
  expect(state.memoryOverrides.middle).toBe(false);
});

test("a failed memory toggle rolls back to the default previous value", async () => {
  sdk.setThreadMemory.mockRejectedValueOnce(new Error("offline"));
  await loadDashboard();

  let failure: unknown;
  await run(() =>
    state.setThreadMemoryEnabled("middle", false).catch((error: unknown) => {
      failure = error;
    }),
  );
  expect(failure).toBeInstanceOf(Error);
  // "middle" had no prior value, so the previous is the default (on).
  expect(state.memoryOverrides.middle).toBe(true);
});

test("a failed toggle rolls back to the real previous, not merely the inverse", async () => {
  await loadDashboard();

  // Turn memory off first; this becomes the real previous value.
  await run(() => state.setThreadMemoryEnabled("middle", false));
  expect(state.memoryOverrides.middle).toBe(false);

  // Re-apply the same value and fail: a naive rollback to !enabled would wrongly
  // flip it to true, so the restore must use the captured previous (false).
  sdk.setThreadMemory.mockRejectedValueOnce(new Error("offline"));
  await run(() =>
    state.setThreadMemoryEnabled("middle", false).catch(() => {}),
  );
  expect(state.memoryOverrides.middle).toBe(false);
});

test("a second memory toggle while one is in flight is ignored and reports false", async () => {
  let resolveFirst: (value: unknown) => void = () => {};
  sdk.setThreadMemory.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
  );
  await loadDashboard();

  let first: Promise<boolean> | undefined;
  let secondResult: boolean | undefined;
  await act(async () => {
    first = state.setThreadMemoryEnabled("middle", false);
    secondResult = await state.setThreadMemoryEnabled("middle", true);
  });
  // The guard holds one write per thread: the second call never reaches the API
  // and reports false so its caller does not claim success.
  expect(sdk.setThreadMemory).toHaveBeenCalledTimes(1);
  expect(secondResult).toBe(false);

  await act(async () => {
    resolveFirst({ threadId: "middle", enabled: false });
    await first;
  });
  expect(state.memoryOverrides.middle).toBe(false);
});
