import assert from "node:assert/strict";
import { test } from "vitest";
import type { ChatItem } from "./dashboard-chat-types";
import {
  canToggleThreadMemory,
  resolveThreadMemoryEnabled,
} from "./thread-memory";

const ME = "user-1";

function item(input: Partial<ChatItem> = {}): ChatItem {
  return {
    id: "t1",
    title: "Chat",
    updatedAt: "2026-12-01T00:00:00.000Z",
    sourceCount: 0,
    visibility: "private",
    createdBy: ME,
    ...input,
  };
}

test("offered on the creator's own private, ordinary chat", () => {
  assert.equal(canToggleThreadMemory(item(), ME), true);
});

test("not offered on a teammate's chat", () => {
  assert.equal(canToggleThreadMemory(item({ createdBy: "other" }), ME), false);
});

test("not offered without a signed-in user", () => {
  assert.equal(canToggleThreadMemory(item(), null), false);
});

test("not offered on a workspace-visible chat", () => {
  assert.equal(
    canToggleThreadMemory(item({ visibility: "workspace" }), ME),
    false,
  );
  assert.equal(
    canToggleThreadMemory(item({ visibility: "public_link" }), ME),
    false,
  );
});

test("not offered on scheduled or sub-agent threads", () => {
  assert.equal(canToggleThreadMemory(item({ origin: "scheduled" }), ME), false);
  assert.equal(canToggleThreadMemory(item({ origin: "subagent" }), ME), false);
  assert.equal(
    canToggleThreadMemory(item({ parentThreadId: "parent" }), ME),
    false,
  );
});

test("not offered on the assistant's host-owned threads", () => {
  assert.equal(
    canToggleThreadMemory(item({ origin: "assistant_router" }), ME),
    false,
  );
  assert.equal(
    canToggleThreadMemory(item({ origin: "assistant_ticket" }), ME),
    false,
  );
});

// N1: a search-result row is built from a stale snapshot; the override must win
// so its label flips (and memory can be turned back on) after a toggle there.
test("resolveThreadMemoryEnabled: an override flips a search-snapshot row", () => {
  const snapshot = { id: "t1", memoryEnabled: true };
  assert.equal(resolveThreadMemoryEnabled(snapshot, {}), true);
  assert.equal(resolveThreadMemoryEnabled(snapshot, { t1: false }), false);
  assert.equal(resolveThreadMemoryEnabled(snapshot, { t1: true }), true);
});

test("resolveThreadMemoryEnabled: defaults to on and reads the loaded value", () => {
  assert.equal(resolveThreadMemoryEnabled({ id: "a" }, {}), true);
  assert.equal(
    resolveThreadMemoryEnabled({ id: "a", memoryEnabled: false }, {}),
    false,
  );
  // The override wins over the loaded value.
  assert.equal(
    resolveThreadMemoryEnabled({ id: "a", memoryEnabled: false }, { a: true }),
    true,
  );
});
