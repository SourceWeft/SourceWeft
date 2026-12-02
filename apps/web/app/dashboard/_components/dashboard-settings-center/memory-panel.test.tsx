// @vitest-environment jsdom

import assert from "node:assert/strict";
import { act, createElement } from "react";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { Memory, MemoryListResponse } from "@sourceweft/contracts/memory";

const list = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();
const restore = vi.fn();
const clear = vi.fn();
const setWorkspaceEnabled = vi.fn();

vi.mock("../../../../lib/sdk", () => ({
  memoryClient: {
    list: (...args: unknown[]) => list(...args),
    create: (...args: unknown[]) => create(...args),
    update: (...args: unknown[]) => update(...args),
    remove: (...args: unknown[]) => remove(...args),
    restore: (...args: unknown[]) => restore(...args),
    clear: (...args: unknown[]) => clear(...args),
    setWorkspaceEnabled: (...args: unknown[]) => setWorkspaceEnabled(...args),
  },
}));

const updateSettings = vi.fn();

vi.mock("../../../../lib/user-settings", () => ({
  useUserSettings: () => ({
    data: { settings: { memory: { enabled: true, autoExtract: true } } },
  }),
  useUpdateUserSettings: () => updateSettings,
}));

vi.mock("../../../../lib/auth-client", () => ({
  authClient: {
    useListOrganizations: () => ({ data: [] }),
    useActiveOrganization: () => ({ data: null }),
  },
}));

vi.mock("../../../../lib/dashboard-workspace-bootstrap", () => ({
  ensureDashboardWorkspace: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { toast } from "sonner";
import { MemoryPanelContent } from "./memory-panel";
import {
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
  withIntl,
} from "@/test/react";

function mem(input: Partial<Memory> = {}): Memory {
  return {
    id: "m1",
    scope: "user",
    content: "likes tea",
    origin: "manual",
    locked: true,
    sourceThreadId: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
    ...input,
  };
}

function response(input: Partial<MemoryListResponse> = {}): MemoryListResponse {
  return {
    user: [],
    workspace: [],
    workspaceEnabled: true,
    autoExtractAvailable: false,
    ...input,
  };
}

async function render(workspaceId: string | null = "ws1") {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, { workspaceId }),
  );
  return container;
}

function rows(element: HTMLElement) {
  return [...element.querySelectorAll('[data-testid="memory-row"]')];
}

async function openAddAndType(element: HTMLElement, value: string) {
  const addButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-add-user"]',
  );
  assert.ok(addButton);
  await act(async () => {
    addButton.click();
  });
  const textarea = element.querySelector<HTMLTextAreaElement>(
    '[data-testid="memory-scope-user"] textarea',
  );
  assert.ok(textarea);
  await act(async () => {
    typeInto(textarea, value);
  });
  const saveButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-save-user"]',
  );
  assert.ok(saveButton);
  await act(async () => {
    saveButton.click();
  });
  await flush();
}

beforeEach(() => {
  list.mockReset();
  create.mockReset();
  update.mockReset();
  remove.mockReset();
  restore.mockReset();
  clear.mockReset();
  setWorkspaceEnabled.mockReset();
  updateSettings.mockReset();
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

afterEach(unmountAll);

test("lists both scopes", async () => {
  list.mockResolvedValue(
    response({
      user: [mem()],
      workspace: [
        mem({ id: "m2", scope: "workspace", content: "prefers metric" }),
      ],
    }),
  );
  const element = await render();
  assert.equal(rows(element).length, 2);
  assert.match(element.textContent ?? "", /likes tea/);
  assert.match(element.textContent ?? "", /prefers metric/);
});

test("adding a memory calls create with the section's scope", async () => {
  list.mockResolvedValue(response());
  create.mockResolvedValue({ action: "added", memory: mem() });
  const element = await render();
  await openAddAndType(element, "likes tea");

  assert.deepEqual(create.mock.calls[0], [
    "ws1",
    { content: "likes tea", scope: "user" },
  ]);
});

test("clear asks for confirmation before clearing", async () => {
  list.mockResolvedValue(response({ user: [mem()] }));
  clear.mockResolvedValue({ deleted: 1 });
  const element = await render();

  const clearButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-clear"]',
  );
  assert.ok(clearButton);
  await act(async () => {
    clearButton.click();
  });
  assert.equal(clear.mock.calls.length, 0);

  const confirm = document.querySelector<HTMLButtonElement>(
    '[data-testid="memory-clear-confirm"]',
  );
  assert.ok(confirm);
  await act(async () => {
    confirm.click();
  });
  await flush();

  assert.equal(clear.mock.calls.length, 1);
  assert.deepEqual(clear.mock.calls[0], ["ws1"]);
});

test("no auto-extract switch when the feature is unavailable", async () => {
  list.mockResolvedValue(response({ autoExtractAvailable: false }));
  const element = await render();
  assert.equal(
    element.querySelector('[data-testid="memory-auto-switch"]'),
    null,
  );
  assert.ok(element.querySelector('[data-testid="memory-master-switch"]'));
});

test("shows the auto-extract switch when available", async () => {
  list.mockResolvedValue(response({ autoExtractAvailable: true }));
  const element = await render();
  assert.ok(element.querySelector('[data-testid="memory-auto-switch"]'));
});

test("marks a scope full and disables its add at the item limit", async () => {
  const many = Array.from({ length: 20 }, (_, index) =>
    mem({ id: `u${index}`, content: `fact ${index}` }),
  );
  list.mockResolvedValue(response({ user: many }));
  const element = await render();
  assert.ok(element.querySelector('[data-testid="memory-full-user"]'));
  const addButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-add-user"]',
  );
  assert.ok(addButton);
  assert.equal(addButton.disabled, true);
});

// I2: a refused save keeps the editor and its text.
test("a failed save keeps the add form open with the typed text", async () => {
  list.mockResolvedValue(response());
  create.mockRejectedValue(new Error("nope"));
  const element = await render();
  await openAddAndType(element, "keep me");

  const textarea = element.querySelector<HTMLTextAreaElement>(
    '[data-testid="memory-scope-user"] textarea',
  );
  assert.ok(textarea);
  assert.equal(textarea.value, "keep me");
});

// I6: server error codes become localized copy, not raw English.
test("maps a server error code to localized copy", async () => {
  list.mockResolvedValue(response());
  create.mockRejectedValue(
    Object.assign(new Error("raw server text"), { code: "MEMORY_LIMIT" }),
  );
  const element = await render();
  await openAddAndType(element, "another fact");

  const messages = vi.mocked(toast.error).mock.calls.map((call) => call[0]);
  assert.ok(messages.includes("This memory list is full. Remove one first."));
  assert.ok(!messages.includes("raw server text"));
});

// I3: switching workspace must not show the previous workspace's entries.
test("switching workspace drops the previous workspace's entries", async () => {
  list.mockImplementation((ws: string) =>
    Promise.resolve(
      ws === "ws1"
        ? response({ user: [mem({ content: "old fact" })] })
        : response({ user: [mem({ id: "m2", content: "new fact" })] }),
    ),
  );
  const { container, render: rerender } = await mountWithIntl(
    createElement(MemoryPanelContent, { workspaceId: "ws1" }),
  );
  assert.match(container.textContent ?? "", /old fact/);

  await rerender(
    withIntl(createElement(MemoryPanelContent, { workspaceId: "ws2" })),
  );
  await flush(2);
  assert.doesNotMatch(container.textContent ?? "", /old fact/);
  assert.match(container.textContent ?? "", /new fact/);
});

// I4: resolving / error / none are distinct — none reads as "no workspace".
test("shows loading while the workspace is resolving", async () => {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, {
      workspaceId: null,
      workspaceStatus: "resolving",
    }),
  );
  assert.match(container.textContent ?? "", /Loading memories/);
  assert.doesNotMatch(container.textContent ?? "", /Open a workspace/);
  assert.equal(list.mock.calls.length, 0);
});

test("shows an error when the workspace cannot be resolved", async () => {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, {
      workspaceId: null,
      workspaceStatus: "error",
    }),
  );
  assert.match(container.textContent ?? "", /Could not open your workspace/);
});

test("shows no-workspace only when there is none", async () => {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, {
      workspaceId: null,
      workspaceStatus: "none",
    }),
  );
  assert.match(container.textContent ?? "", /Open a workspace/);
  assert.equal(list.mock.calls.length, 0);
});

// I5: workspace-off disables ALL memory in the workspace, user-scope included.
test("says no memory is read or saved when the workspace has it off", async () => {
  list.mockResolvedValue(response({ workspaceEnabled: false, user: [mem()] }));
  const element = await render();
  assert.match(element.textContent ?? "", /no memory is read or saved/i);
});

async function clickUndo(element: HTMLElement) {
  const undo = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-undo"] button',
  );
  assert.ok(undo, "Undo must be inside the panel");
  await act(async () => {
    undo.click();
  });
  await flush();
}

test("deleting a memory removes it and Undo restores it", async () => {
  list
    .mockResolvedValueOnce(response({ user: [mem()] }))
    .mockResolvedValue(response({ user: [] }));
  remove.mockResolvedValue({ ok: true });
  restore.mockResolvedValue({ ok: true });
  const element = await render();
  assert.equal(rows(element).length, 1);

  const deleteButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-row"] button[aria-label="Delete memory"]',
  );
  assert.ok(deleteButton);
  await act(async () => {
    deleteButton.click();
  });
  await flush();
  assert.deepEqual(remove.mock.calls[0], ["ws1", "m1"]);

  // The settings dialog treats a click on a toast as a click outside and
  // closes, so Undo has to be a button inside the panel itself.
  await clickUndo(element);
  assert.deepEqual(restore.mock.calls[0], ["ws1", "m1"]);
});

// N3: a fast Undo triggers its own reload; the delete's slower reload resolving
// afterwards must not overwrite the restored list.
test("a fast Undo is not overwritten by the delete's slower reload", async () => {
  const pending: Array<(value: MemoryListResponse) => void> = [];
  list.mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  remove.mockResolvedValue({ ok: true });
  restore.mockResolvedValue({ ok: true });

  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, { workspaceId: "ws1" }),
  );
  // Resolve the initial load with one memory.
  await act(async () => {
    pending[0]!(response({ user: [mem()] }));
  });
  await flush();
  assert.equal(rows(container).length, 1);

  // Delete it: remove resolves, the Undo toast shows, the delete's reload starts.
  const deleteButton = container.querySelector<HTMLButtonElement>(
    '[data-testid="memory-row"] button[aria-label="Delete memory"]',
  );
  assert.ok(deleteButton);
  await act(async () => {
    deleteButton.click();
  });
  await flush();

  // Fire Undo: restore resolves, the restore's (newer) reload starts.
  await clickUndo(container);

  // Resolve out of order: the restore's reload (restored list) lands first, then
  // the delete's older reload (empty) — which must be ignored.
  await act(async () => {
    pending[2]!(response({ user: [mem()] }));
  });
  await act(async () => {
    pending[1]!(response({ user: [] }));
  });
  await flush();

  assert.equal(rows(container).length, 1);
});

test("no workspace means no request and an empty state", async () => {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, { workspaceId: null }),
  );
  assert.equal(list.mock.calls.length, 0);
  assert.match(container.textContent ?? "", /Open a workspace/i);
});

test("the Undo notice goes away once the memory is restored", async () => {
  list
    .mockResolvedValueOnce(response({ user: [mem()] }))
    .mockResolvedValueOnce(response({ user: [] }))
    .mockResolvedValue(response({ user: [mem()] }));
  remove.mockResolvedValue({ ok: true });
  restore.mockResolvedValue({ ok: true });
  const element = await render();
  const deleteButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-row"] button[aria-label="Delete memory"]',
  );
  assert.ok(deleteButton);
  await act(async () => {
    deleteButton.click();
  });
  await flush();
  assert.ok(element.querySelector('[data-testid="memory-undo"]'));
  await clickUndo(element);
  assert.equal(element.querySelector('[data-testid="memory-undo"]'), null);
  assert.equal(rows(element).length, 1);
});
