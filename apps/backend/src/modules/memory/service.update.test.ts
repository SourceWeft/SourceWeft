import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const repo = vi.hoisted(() => ({
  findLiveById: vi.fn(),
  liveRowsInScope: vi.fn(),
  lockUserForWrite: vi.fn(),
  recordVersion: vi.fn(),
  raiseByokFlag: vi.fn(),
  written: vi.fn(),
}));

// Everything that touches the database is faked; the row mapping is real.
vi.mock("./repository", async () => {
  const actual =
    await vi.importActual<typeof import("./repository")>("./repository");
  const tx = {
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => [repo.written(values)],
        }),
      }),
    }),
  };
  return {
    ...actual,
    ...repo,
    db: { transaction: (run: (handle: unknown) => unknown) => run(tx) },
  };
});

import { updateMemory } from "./service";

const actor = { userId: "u", teamId: "t", workspaceId: "w" };
const row = {
  id: "m_1",
  userId: "u",
  scope: "user",
  teamId: null,
  workspaceId: null,
  content: "prefers metric units",
  origin: "tool",
  locked: false,
  fromByok: true,
  sourceThreadId: null,
  sourceMessageId: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  deletedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  repo.findLiveById.mockResolvedValue(row);
  repo.liveRowsInScope.mockResolvedValue([]);
  repo.raiseByokFlag.mockImplementation(async (_tx, current) => current);
  repo.recordVersion.mockResolvedValue("ver_1");
  repo.written.mockImplementation((values) => ({ ...row, ...values }));
});

test("changing only the scope keeps the content and records no version", async () => {
  const result = await updateMemory(actor, "m_1", {
    scope: "workspace",
    origin: "manual",
  });
  assert.ok(result.ok);
  assert.equal(result.action, "updated");
  assert.equal(result.memory.content, row.content);
  assert.equal(result.memory.scope, "workspace");
  const written = repo.written.mock.calls[0]![0];
  assert.equal(written.teamId, "t");
  assert.equal(written.workspaceId, "w");
  assert.equal(repo.recordVersion.mock.calls.length, 0);
  // A scope-only move writes no version and reports the scope it came from, so
  // its undo moves the scope back rather than reverting unrelated older text.
  assert.ok(result.action === "updated");
  assert.equal(result.versionId, null);
  assert.equal(result.previousScope, "user");
  // A memory leaves this module without its owner or its BYOK provenance.
  assert.equal("userId" in result.memory, false);
  assert.equal("fromByok" in result.memory, false);
});

test("changing only the content keeps the scope and records the old text", async () => {
  const result = await updateMemory(actor, "m_1", {
    content: "  prefers imperial units  ",
    origin: "manual",
  });
  assert.ok(result.ok);
  assert.equal(result.memory.content, "prefers imperial units");
  assert.equal(result.memory.scope, "user");
  assert.equal(repo.recordVersion.mock.calls[0]![1].content, row.content);
  // The written version id rides back so an undo reverts this exact edit.
  assert.ok(result.action === "updated");
  assert.equal(result.versionId, "ver_1");
  assert.equal(result.previousScope, "user");
});

test("empty, blank, or punctuation-only content is refused with EMPTY", async () => {
  for (const content of ["", "   ", "...", "   ??!  "]) {
    assert.deepEqual(
      await updateMemory(actor, "m_1", { content, origin: "manual" }),
      { ok: false, code: "EMPTY" },
    );
  }
  assert.equal(repo.written.mock.calls.length, 0);
});

test("a manual edit that only fixes case or punctuation is saved", async () => {
  // "prefers metric units" → "Prefers metric units." normalizes to the same
  // string, but a hand edit means exactly that change, so it must stick.
  const result = await updateMemory(actor, "m_1", {
    content: "Prefers metric units.",
    origin: "manual",
  });
  assert.ok(result.ok);
  assert.equal(result.action, "updated");
  assert.equal(result.memory.content, "Prefers metric units.");
  assert.equal(repo.recordVersion.mock.calls[0]![1].content, row.content);
});

test("a tool edit that only changes case still dedups to unchanged", async () => {
  const result = await updateMemory(actor, "m_1", {
    content: "Prefers metric units.",
    origin: "tool",
  });
  assert.ok(result.ok);
  assert.equal(result.action, "unchanged");
  assert.equal(repo.written.mock.calls.length, 0);
});

test("a move into a full scope is refused", async () => {
  repo.liveRowsInScope.mockResolvedValue(
    Array.from({ length: 50 }, () => ({ content: "x" })),
  );
  assert.deepEqual(
    await updateMemory(actor, "m_1", {
      scope: "workspace",
      origin: "manual",
    }),
    { ok: false, code: "LIMIT" },
  );
  assert.equal(repo.written.mock.calls.length, 0);
});

test("an unknown memory and a credential are refused", async () => {
  assert.deepEqual(
    await updateMemory(actor, "m_1", {
      content: "password: hunter2hunter2",
      origin: "manual",
    }),
    { ok: false, code: "SENSITIVE" },
  );
  repo.findLiveById.mockResolvedValue(undefined);
  assert.deepEqual(
    await updateMemory(actor, "m_x", { scope: "user", origin: "manual" }),
    { ok: false, code: "NOT_FOUND" },
  );
  assert.equal(repo.written.mock.calls.length, 0);
});
