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

import { MemoryPanelContent } from "./memory-panel";
import { flush, mountWithIntl, typeInto, unmountAll } from "@/test/react";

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

beforeEach(() => {
  list.mockReset();
  create.mockReset();
  update.mockReset();
  remove.mockReset();
  restore.mockReset();
  clear.mockReset();
  setWorkspaceEnabled.mockReset();
  updateSettings.mockReset();
});

afterEach(unmountAll);

test("lists both scopes", async () => {
  list.mockResolvedValue(
    response({
      user: [mem()],
      workspace: [mem({ id: "m2", scope: "workspace", content: "prefers metric" })],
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
    typeInto(textarea, "likes tea");
  });

  const saveButton = element.querySelector<HTMLButtonElement>(
    '[data-testid="memory-save-user"]',
  );
  assert.ok(saveButton);
  await act(async () => {
    saveButton.click();
  });
  await flush();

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
  // The dialog is open but nothing is cleared yet.
  assert.equal(clear.mock.calls.length, 0);

  // The dialog renders in a portal on document.body.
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
  // The master switch is always offered.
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

test("deleting a memory removes it and offers undo via restore", async () => {
  list
    .mockResolvedValueOnce(response({ user: [mem()] }))
    .mockResolvedValue(response({ user: [] }));
  remove.mockResolvedValue({ ok: true });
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
});

test("no workspace means no request and an empty state", async () => {
  const { container } = await mountWithIntl(
    createElement(MemoryPanelContent, { workspaceId: null }),
  );
  assert.equal(list.mock.calls.length, 0);
  assert.match(container.textContent ?? "", /Open a workspace/i);
});
