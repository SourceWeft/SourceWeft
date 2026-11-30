// @vitest-environment jsdom
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, test, vi } from "vitest";

const remove = vi.fn(async () => ({ ok: true }));
const revert = vi.fn(async () => ({ ok: true }));
const restore = vi.fn(async () => ({ ok: true }));

vi.mock("../../../../../lib/sdk", () => ({
  memoryClient: { remove, revert, restore },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const {
  MemoryToolCard,
  memoryUndoKind,
  readMemoryCardDisplay,
  isMemoryToolCard,
} = await import("./memory-tool-card");
const { button, click, flush, mountWithIntl, unmountAll } = await import(
  "@/test/react"
);
const { withIntl } = await import("@/test/react");
import type { ToolCallRecord } from "./types";

afterEach(async () => {
  await unmountAll();
  remove.mockClear();
  revert.mockClear();
  restore.mockClear();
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
  overrides: Record<string, unknown> = {},
) {
  return {
    type: "memory_tool_result",
    ok: true,
    action,
    memory: { id: "mem_1", scope: "user", content: "prefers dark mode", ...overrides },
  };
}

test("the two memory tools own the card", () => {
  assert.equal(isMemoryToolCard("memory_save"), true);
  assert.equal(isMemoryToolCard("memory_forget"), true);
  assert.equal(isMemoryToolCard("read_file"), false);
});

test("each action maps to its own undo", () => {
  assert.equal(memoryUndoKind("added"), "remove");
  assert.equal(memoryUndoKind("updated"), "revert");
  assert.equal(memoryUndoKind("forgotten"), "restore");
  assert.equal(memoryUndoKind("unchanged"), null);
});

test("a non-memory output renders nothing", () => {
  assert.equal(readMemoryCardDisplay(memoryCall({ foo: 1 })), null);
});

test("the card shows the memory content", () => {
  const html = renderToStaticMarkup(
    withIntl(createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("added")),
      workspaceId: "ws_1",
    })),
  );
  assert.match(html, /Remembered this/);
  assert.match(html, /prefers dark mode/);
});

test("a failed save shows that nothing was saved and offers no undo", () => {
  const html = renderToStaticMarkup(
    withIntl(createElement(MemoryToolCard, {
      toolCall: memoryCall({
        type: "memory_tool_result",
        ok: false,
        code: "LIMIT",
        message: "full",
      }),
      workspaceId: "ws_1",
    })),
  );
  assert.match(html, /Memory not saved/);
  assert.ok(!html.includes(">Undo<"));
});

test("without a workspace id the undo button is not rendered", () => {
  const html = renderToStaticMarkup(
    withIntl(createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("added")),
      workspaceId: null,
    })),
  );
  assert.match(html, /prefers dark mode/);
  assert.ok(!html.includes(">Undo<"));
});

test("undoing an added memory removes it", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("added")),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(remove.mock.calls[0], ["ws_1", "mem_1"]);
  assert.equal(revert.mock.calls.length, 0);
  assert.equal(restore.mock.calls.length, 0);
});

test("undoing an updated memory reverts it", async () => {
  await mountWithIntl(
    createElement(MemoryToolCard, {
      toolCall: memoryCall(savedOutput("updated")),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(revert.mock.calls[0], ["ws_1", "mem_1"]);
});

test("a redacted result shows a neutral state with no content or undo", () => {
  const html = renderToStaticMarkup(
    withIntl(createElement(MemoryToolCard, {
      toolCall: memoryCall({ type: "memory_tool_result", redacted: true }),
      workspaceId: "ws_1",
    })),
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
      toolCall: memoryCall(savedOutput("forgotten"), { tool: "memory_forget" }),
      workspaceId: "ws_1",
    }),
  );
  await click(button("Undo"));
  await flush(2);
  assert.deepEqual(restore.mock.calls[0], ["ws_1", "mem_1"]);
});
