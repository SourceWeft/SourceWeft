import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { z } from "zod";

const saveMemory = vi.fn();
const forgetMemory = vi.fn();
const listMemories = vi.fn();

vi.mock("./service", () => ({ saveMemory, forgetMemory, listMemories }));

const { createMemoryAgentTools } = await import("./agent-tools");

const context = {
  userId: "user_1",
  teamId: "team_1",
  workspaceId: "ws_1",
  threadId: "thread_1",
  sourceMessageId: "msg_1",
  fromByok: true,
};

function tools() {
  const [save, forget] = createMemoryAgentTools(context);
  return { save: save!, forget: forget! };
}

/** The keys a tool's input schema actually exposes. */
function schemaKeys(tool: { schema: unknown }) {
  const shape = (tool.schema as z.ZodObject<z.ZodRawShape>).shape;
  return Object.keys(shape).sort();
}

const IDENTITY_FIELDS = [
  "userId",
  "teamId",
  "workspaceId",
  "threadId",
  "sourceMessageId",
  "fromByok",
  "origin",
];

beforeEach(() => {
  saveMemory.mockReset();
  forgetMemory.mockReset();
  listMemories.mockReset();
});

test("neither tool's schema carries any identity field", () => {
  const { save, forget } = tools();
  assert.deepEqual(schemaKeys(save), ["content", "id", "scope"]);
  assert.deepEqual(schemaKeys(forget), ["id"]);
  for (const field of IDENTITY_FIELDS) {
    assert.equal(schemaKeys(save).includes(field), false, field);
    assert.equal(schemaKeys(forget).includes(field), false, field);
  }
});

test("memory_save closes identity over server-side and marks the result", async () => {
  saveMemory.mockResolvedValue({
    ok: true,
    action: "added",
    memory: {
      id: "mem_1",
      scope: "user",
      content: "likes dark mode",
      origin: "tool",
      locked: false,
    },
  });
  const { save } = tools();

  const result = await save.invoke({
    content: "likes dark mode",
    scope: "user",
  });

  assert.deepEqual(result, {
    type: "memory_tool_result",
    ok: true,
    action: "added",
    memory: { id: "mem_1", scope: "user", content: "likes dark mode" },
    undo: { kind: "remove" },
  });
  // The actor and provenance come from the closure, never the model's args.
  assert.deepEqual(saveMemory.mock.calls[0]![0], {
    userId: "user_1",
    teamId: "team_1",
    workspaceId: "ws_1",
  });
  assert.deepEqual(saveMemory.mock.calls[0]![1], {
    content: "likes dark mode",
    scope: "user",
    id: undefined,
    origin: "tool",
    sourceThreadId: "thread_1",
    sourceMessageId: "msg_1",
    fromByok: true,
  });
});

test("an updated save maps each kind of change to its undo", async () => {
  const { save } = tools();
  const base = {
    id: "mem_1",
    content: "status: shipped",
    origin: "tool" as const,
    locked: false,
  };

  // Content changed (a version was written): revert, keyed to that version.
  saveMemory.mockResolvedValueOnce({
    ok: true,
    action: "updated",
    memory: { ...base, scope: "user" },
    versionId: "ver_1",
    previousScope: "user",
  });
  let result = await save.invoke({ content: "status: shipped", scope: "user" });
  assert.deepEqual(result.undo, { kind: "revert", versionId: "ver_1" });

  // Scope only moved (no version): move the scope back, never revert.
  saveMemory.mockResolvedValueOnce({
    ok: true,
    action: "updated",
    memory: { ...base, scope: "workspace" },
    versionId: null,
    previousScope: "user",
  });
  result = await save.invoke({
    content: "status: shipped",
    scope: "workspace",
  });
  assert.deepEqual(result.undo, { kind: "move", toScope: "user" });

  // Both changed: revert the content and move the scope back.
  saveMemory.mockResolvedValueOnce({
    ok: true,
    action: "updated",
    memory: { ...base, scope: "workspace" },
    versionId: "ver_2",
    previousScope: "user",
  });
  result = await save.invoke({
    content: "status: shipped",
    scope: "workspace",
  });
  assert.deepEqual(result.undo, {
    kind: "revertMove",
    versionId: "ver_2",
    toScope: "user",
  });
});

test("memory_save returns the refusal code when a scope is full", async () => {
  saveMemory.mockResolvedValue({ ok: false, code: "LIMIT" });
  const { save } = tools();

  const result = await save.invoke({ content: "x", scope: "workspace" });

  assert.equal(result.ok, false);
  assert.equal(result.code, "LIMIT");
  assert.equal(result.type, "memory_tool_result");
  assert.equal(typeof result.message, "string");
});

test("memory_save never throws into the agent", async () => {
  saveMemory.mockRejectedValue(new Error("db down"));
  const { save } = tools();

  const result = await save.invoke({ content: "x", scope: "user" });

  assert.deepEqual(result, {
    type: "memory_tool_result",
    ok: false,
    code: "ERROR",
    message: "The memory could not be saved; do not retry automatically.",
  });
});

test("memory_forget reads the memory, forgets it, and reports what went", async () => {
  listMemories.mockResolvedValue({
    user: [{ id: "mem_1", scope: "user", content: "likes dark mode" }],
    workspace: [],
  });
  forgetMemory.mockResolvedValue(true);
  const { forget } = tools();

  const result = await forget.invoke({ id: "mem_1" });

  assert.deepEqual(result, {
    type: "memory_tool_result",
    ok: true,
    action: "forgotten",
    memory: { id: "mem_1", scope: "user", content: "likes dark mode" },
    undo: { kind: "restore" },
  });
  assert.deepEqual(forgetMemory.mock.calls[0]![0], {
    userId: "user_1",
    teamId: "team_1",
    workspaceId: "ws_1",
  });
});

test("memory_forget is NOT_FOUND for an id that is not the caller's own", async () => {
  listMemories.mockResolvedValue({ user: [], workspace: [] });
  const { forget } = tools();

  const result = await forget.invoke({ id: "mem_missing" });

  assert.equal(result.ok, false);
  assert.equal(result.code, "NOT_FOUND");
  assert.equal(forgetMemory.mock.calls.length, 0);
});

/** The `memory_save` tool's description for a given save mode. */
function saveDescription(options?: { autoSave?: boolean }) {
  const [save] = createMemoryAgentTools(context, options);
  return (save as unknown as { description: string }).description;
}

test("by default memory_save tells the model to save lasting facts on its own", () => {
  const description = saveDescription();
  assert.ok(description.includes("without being asked"), "English proactive lead");
  assert.ok(description.includes("无需用户要求"), "Chinese proactive lead");
  assert.ok(description.includes("one-off task details"), "skip one-off details");
  assert.ok(
    description.includes("Do not duplicate a memory already in your memory context"),
    "no-duplicate guidance",
  );
  // The explicit-request-only lead must NOT be used in this variant.
  assert.ok(
    !description.includes("explicitly asks you in this turn to remember something"),
    "no manual-only lead",
  );
  // The sensitive-data bar and the bilingual tail are kept either way.
  assert.ok(description.includes("passwords"));
  assert.ok(description.includes("不记密钥"));
});

test("passing autoSave true keeps the proactive description (explicit default)", () => {
  assert.equal(saveDescription({ autoSave: true }), saveDescription());
});

test("with autoSave off memory_save is limited to an explicit request this turn", () => {
  const description = saveDescription({ autoSave: false });
  assert.ok(
    description.includes("only when the user explicitly asks you in this turn to remember something"),
    "English explicit-request lead",
  );
  assert.ok(description.includes("仅在用户本轮明确要求记住某事时才调用"), "Chinese explicit-request lead");
  // The proactive lead must NOT appear when saving on its own is off.
  assert.ok(!description.includes("without being asked"), "no proactive English lead");
  assert.ok(!description.includes("无需用户要求"), "no proactive Chinese lead");
  // Same sensitive-data bar as the default variant.
  assert.ok(description.includes("passwords"));
  assert.ok(description.includes("不记密钥"));
});

/** The `memory_forget` tool's description for a given save mode. */
function forgetDescription(options?: { autoSave?: boolean }) {
  const [, forget] = createMemoryAgentTools(context, options);
  return (forget as unknown as { description: string }).description;
}

test("with autoSave on both tools license tidying duplicates", () => {
  const save = saveDescription();
  // memory_save tells the model to merge and forget the extra one.
  assert.ok(save.includes("tidy them"), "English merge guidance");
  assert.ok(save.includes("forget the other with memory_forget"));
  assert.ok(save.includes("never touch a locked memory this way"));
  assert.ok(save.includes("顺手整理"), "Chinese merge guidance");

  const forget = forgetDescription();
  assert.ok(
    forget.includes("merging duplicates on your own while chatting"),
    "forget tidy clause",
  );
  assert.ok(forget.includes("never forget a locked memory this way"));
  assert.ok(forget.includes("整理重复记忆时也可删除"), "Chinese forget tidy clause");
});

test("with autoSave off neither tool mentions tidying on its own", () => {
  const save = saveDescription({ autoSave: false });
  assert.ok(!save.includes("tidy them"), "no English merge guidance");
  assert.ok(!save.includes("顺手整理"), "no Chinese merge guidance");

  const forget = forgetDescription({ autoSave: false });
  assert.ok(
    !forget.includes("merging duplicates on your own"),
    "no forget tidy clause",
  );
  assert.ok(!forget.includes("整理重复记忆时也可删除"), "no Chinese forget tidy clause");
  // It stays an explicit-request tool.
  assert.ok(forget.includes("only when the user asks to forget"));
});

test("a real memory tool result serializes `type` first", async () => {
  // The size-independent redaction detectors key on a `{"type":"<marker>"`
  // prefix, so the real tool result must serialize its `type` as the first key.
  saveMemory.mockResolvedValue({
    ok: true,
    action: "added",
    memory: {
      id: "mem_1",
      scope: "user",
      content: "likes dark mode",
      origin: "tool",
      locked: false,
    },
  });
  const { save } = tools();

  const result = await save.invoke({
    content: "likes dark mode",
    scope: "user",
  });
  assert.ok(JSON.stringify(result).startsWith('{"type":"memory_tool_result"'));
});
