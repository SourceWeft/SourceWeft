// @vitest-environment jsdom
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, test, vi } from "vitest";

const remove = vi.fn(async () => ({ ok: true }));
const revert = vi.fn(async () => ({ ok: true }));
const restore = vi.fn(async () => ({ ok: true }));
const update = vi.fn(async () => ({ action: "updated", memory: {} }));

vi.mock("../../../../../lib/sdk", () => ({
  memoryClient: { remove, revert, restore, update },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { MemoryToolCard, readMemoryCardDisplay, isMemoryToolCard } =
  await import("./memory-tool-card");
const { button, click, flush, mountWithIntl, unmountAll } =
  await import("@/test/react");
const { withIntl } = await import("@/test/react");
import type { ToolCallRecord } from "./types";
import { normalizeToolCallRecord } from "../../[threadId]/_thread/message-normalizers";

afterEach(async () => {
  await unmountAll();
  remove.mockClear();
  revert.mockClear();
  restore.mockClear();
  update.mockClear();
});

function memoryCall(
  output: unknown,
  overrides: Partial<ToolCallRecord> = {},
): ToolCallRecord {
  return {
    id: "mem-call-1",
    tool: "memory_save",
    input: {},
    output,
    latencyMs: 1,
    status: "completed",
    error: null,
    ...overrides,
  };
}

function savedOutput(
  action: "added" | "updated" | "unchanged" | "forgotten",
  options: {
    undo?: unknown;
    memory?: Record<string, unknown>;
  } = {},
) {
  return {
    type: "memory_tool_result",
    ok: true,
    action,
    memory: {
      id: "mem_1",
      scope: "user",
      content: "prefers dark mode",
      ...options.memory,
    },
    ...(options.undo !== undefined ? { undo: options.undo } : {}),
  };
}

test("the two memory tools own the card", () => {
  assert.equal(isMemoryToolCard("memory_save"), true);
  assert.equal(isMemoryToolCard("memory_forget"), true);
  assert.equal(isMemoryToolCard("read_file"), false);
});

test("the undo descriptor is read straight from the result", () => {
  const display = readMemoryCardDisplay(
    memoryCall(
      savedOutput("updated", {
        memory: { scope: "workspace" },
        undo: { kind: "move", toScope: "user" },
      }),
    ),
  );
  assert.ok(display && display.ok && !display.redacted);
  assert.deepEqual(display.undo, { kind: "move", toScope: "user" });
});

test("a result without an undo descriptor falls back to its action", () => {
  // Legacy stored results predate `undo`: an updated memory reverts, with no
  // version id, as it did before the descriptor existed.
  const display = readMemoryCardDisplay(memoryCall(savedOutput("updated")));
  assert.ok(display && display.ok && !display.redacted);
  assert.deepEqual(display.undo, { kind: "revert" });
  const unchanged = readMemoryCardDisplay(memoryCall(savedOutput("unchanged")));
  assert.ok(unchanged && unchanged.ok && !unchanged.redacted);
  assert.equal(unchanged.undo, null);
});

test("a malformed move undo is dropped rather than trusted", () => {
  const display = readMemoryCardDisplay(
    memoryCall(savedOutput("updated", { undo: { kind: "move" } })),
  );
  assert.ok(display && display.ok && !display.redacted);
  // No valid scope to move back to, and the action is "updated", so it falls
  // back to a revert rather than a broken move.
  assert.deepEqual(display.undo, { kind: "revert" });
});

test("a non-memory output renders nothing", () => {
  assert.equal(readMemoryCardDisplay(memoryCall({ foo: 1 })), null);
});

test("the card shows the memory content", () => {
  const html = renderToStaticMarkup(
    withIntl(
      createElement(MemoryToolCard, {
        toolCall: memoryCall(savedOutput("added")),
        workspaceId: "ws_1",
      }),
    ),
  );
  assert.match(html, /Remembered this/);
  assert.match(html, /prefers dark mode/);
});

test("a failed save shows that nothing was saved and offers no undo", () => {
  const html = renderToStaticMarkup(
    withIntl(
      createElement(MemoryToolCard, {
        toolCall: memoryCall({
          type: "memory_tool_result",
          ok: false,
          code: "LIMIT",
          message: "full",
        }),
        workspaceId: "ws_1",
      }),
    ),
  );
  assert.match(html, /Memory not saved/);
  assert.ok(!html.includes(">Undo<"));
});

test("without a workspace id the undo button is not rendered", () => {
  const html = renderToStaticMarkup(
    withIntl(
      createElement(MemoryToolCard, {
        toolCall: memoryCall(savedOutput("added")),
        workspaceId: null,
      }),
    ),
  );
  assert.match(html, /prefers dark mode/);
  assert.ok(!html.includes(">Undo<"));
});

test("undoing an added memory removes it", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("added", { undo: { kind: "remove" } })),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(remove.mock.calls[0], ["ws_1", "mem_1"]);
  assert.equal(revert.mock.calls.length, 0);
  assert.equal(restore.mock.calls.length, 0);
  assert.equal(update.mock.calls.length, 0);
});

test("undoing a content change reverts to the version it wrote", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(
        savedOutput("updated", {
          undo: { kind: "revert", versionId: "ver_9" },
        }),
      ),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(revert.mock.calls[0], ["ws_1", "mem_1", "ver_9"]);
  assert.equal(update.mock.calls.length, 0);
});

test("undoing a scope-only move moves the scope back, never reverts", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(
        savedOutput("updated", {
          memory: { scope: "workspace" },
          undo: { kind: "move", toScope: "user" },
        }),
      ),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(update.mock.calls[0], ["ws_1", "mem_1", { scope: "user" }]);
  assert.equal(revert.mock.calls.length, 0);
});

test("undoing a content-and-scope change reverts then moves back", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(
        savedOutput("updated", {
          memory: { scope: "workspace" },
          undo: { kind: "revertMove", versionId: "ver_9", toScope: "user" },
        }),
      ),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(revert.mock.calls[0], ["ws_1", "mem_1", "ver_9"]);
  assert.deepEqual(update.mock.calls[0], ["ws_1", "mem_1", { scope: "user" }]);
});

test("a legacy updated result reverts without a version id", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("updated")),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(revert.mock.calls[0], ["ws_1", "mem_1", undefined]);
});

test("a redacted result shows a neutral state with no content or undo", () => {
  const html = renderToStaticMarkup(
    withIntl(
      createElement(MemoryToolCard, {
        toolCall: memoryCall({ type: "memory_tool_result", redacted: true }),
        workspaceId: "ws_1",
      }),
    ),
  );
  assert.match(html, /Memory updated/);
  assert.ok(!html.includes(">Undo<"));
  assert.ok(!html.includes("prefers dark mode"));
  const display = readMemoryCardDisplay(
    memoryCall({ type: "memory_tool_result", redacted: true }),
  );
  assert.deepEqual(display, { ok: true, redacted: true });
});

test("undoing a forgotten memory restores it", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(
        savedOutput("forgotten", { undo: { kind: "restore" } }),
        {
          tool: "memory_forget",
        },
      ),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(restore.mock.calls[0], ["ws_1", "mem_1"]);
});

// What the server really stores and streams is the serialized LangChain
// ToolMessage, with the result as a JSON string inside it. The app's own
// normalizer runs before the card ever sees it.
function serializedToolMessage(result: unknown) {
  return {
    lc: 1,
    type: "constructor",
    id: ["langchain_core", "messages", "ToolMessage"],
    kwargs: {
      name: "memory_save",
      status: "success",
      content: JSON.stringify(result),
    },
  };
}

test("a stored memory call renders after the app's own normalization", () => {
  const call = normalizeToolCallRecord({
    id: "call-1",
    tool: "memory_save",
    status: "completed",
    input: { content: "prefers dark mode", scope: "user" },
    output: serializedToolMessage(
      savedOutput("added", { undo: { kind: "remove" } }),
    ),
  });
  assert.ok(call);
  const display = readMemoryCardDisplay(call);
  assert.ok(display && display.ok && !display.redacted);
  assert.equal(display.content, "prefers dark mode");
  assert.deepEqual(display.undo, { kind: "remove" });
});

test("a raw serialized ToolMessage is read too", () => {
  const display = readMemoryCardDisplay(
    memoryCall(serializedToolMessage(savedOutput("forgotten"))),
  );
  assert.ok(display && display.ok && !display.redacted);
  assert.equal(display.action, "forgotten");
});

test("a normalized envelope that holds no memory result renders nothing", () => {
  assert.equal(
    readMemoryCardDisplay(memoryCall({ content: "plain text" })),
    null,
  );
});
