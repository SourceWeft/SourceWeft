import assert from "node:assert/strict";
import { test } from "vitest";
import type { MessageRecord } from "../../content/types";
import {
  ASSISTANT_EXCERPT_MAX_CHARS,
  buildExtractionBatch,
  MAX_BATCH_CONVERSATION_CHARS,
  MAX_BATCH_MESSAGES,
  selectExtractionBatch,
  USER_MESSAGE_MAX_CHARS,
} from "./input";

let clock = 0;
function at(): string {
  // One millisecond apart, in creation order, so `(createdAt, id)` is stable.
  clock += 1;
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0, clock)).toISOString();
}

function message(
  overrides: Partial<MessageRecord> & Pick<MessageRecord, "id" | "role">,
): MessageRecord {
  return {
    teamId: "team",
    workspaceId: "ws",
    threadId: "thread",
    parentMessageId: null,
    content: "",
    createdBy: "user",
    model: null,
    creditsConsumed: null,
    contentJson: {},
    metadata: {},
    createdAt: at(),
    ...overrides,
  };
}

function user(
  id: string,
  content: string,
  metadata: Record<string, unknown> = { llmExecutionMode: "GLOBAL" },
): MessageRecord {
  return message({ id, role: "user", content, metadata });
}

function assistant(id: string, content: string): MessageRecord {
  return message({ id, role: "assistant", content });
}

function select(messages: MessageRecord[], extra?: Record<string, unknown>) {
  return selectExtractionBatch({
    messages,
    memoryExtractAfter: null,
    cursor: null,
    activeAssistantMessageId: null,
    // The `message()` helper authors every message as "user", so that is the
    // default thread owner; foreign-author tests override it.
    threadOwnerUserId: "user",
    ...extra,
  });
}

test("returns null when there is nothing after the cursor", () => {
  assert.equal(select([]), null);
  const only = user("u1", "hello");
  assert.equal(
    select([only], {
      cursor: { messageId: "u1", createdAt: new Date(only.createdAt) },
    }),
    null,
  );
});

test("keeps the member's user and assistant text in order", () => {
  const batch = select([
    user("u1", "I use Postgres"),
    assistant("a1", "Noted."),
    user("u2", "and Drizzle"),
  ]);
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.text),
    ["I use Postgres", "and Drizzle"],
  );
  assert.deepEqual(
    batch.assistantExcerpts.map((m) => m.text),
    ["Noted."],
  );
  assert.equal(batch.last.id, "u2");
});

test("never includes tool or system message content", () => {
  const batch = select([
    user("u1", "question"),
    message({ id: "t1", role: "tool", content: "SECRET TOOL OUTPUT" }),
    message({ id: "s1", role: "system", content: "SYSTEM PROMPT" }),
  ]);
  assert.ok(batch);
  const serialized = JSON.stringify(batch);
  assert.ok(!serialized.includes("SECRET TOOL OUTPUT"));
  assert.ok(!serialized.includes("SYSTEM PROMPT"));
});

test("drops error turns and empty placeholders but still advances past them", () => {
  const batch = select([
    user("u1", "hi"),
    assistant("a1", "   "),
    message({
      id: "a2",
      role: "assistant",
      content: "boom",
      metadata: { isError: true },
    }),
  ]);
  assert.ok(batch);
  assert.equal(batch.assistantExcerpts.length, 0);
  assert.deepEqual(
    batch.userMessages.map((m) => m.id),
    ["u1"],
  );
  // The cursor still advances past the dropped messages.
  assert.equal(batch.last.id, "a2");
});

test("drops a user turn marked as an error", () => {
  const batch = select([
    message({
      id: "u1",
      role: "user",
      content: "bad",
      metadata: { isError: true },
    }),
    user("u2", "good"),
  ]);
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.text),
    ["good"],
  );
});

test("cuts off at the reply still being written; its user turn is kept", () => {
  const batch = select(
    [
      user("u1", "done turn"),
      assistant("a1", "answer"),
      user("u2", "new ask"),
      assistant("a2", ""), // empty placeholder, the active run's reply
    ],
    { activeAssistantMessageId: "a2" },
  );
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.id),
    ["u1", "u2"],
  );
  // The cursor stops at the triggering user message, never at/after the reply.
  assert.equal(batch.last.id, "u2");
});

test("excludes superseded message versions", () => {
  const original = user("u1", "old text");
  const edited = message({
    id: "u1b",
    role: "user",
    content: "new text",
    parentMessageId: "u1",
  });
  const batch = select([original, edited]);
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.text),
    ["new text"],
  );
});

test("truncates user text to 4000 and assistant to 500 code points", () => {
  const longUser = "x".repeat(USER_MESSAGE_MAX_CHARS + 50);
  const longAssistant = "y".repeat(ASSISTANT_EXCERPT_MAX_CHARS + 50);
  const batch = select([user("u1", longUser), assistant("a1", longAssistant)]);
  assert.ok(batch);
  assert.equal([...batch.userMessages[0]!.text].length, USER_MESSAGE_MAX_CHARS);
  assert.equal(
    [...batch.assistantExcerpts[0]!.text].length,
    ASSISTANT_EXCERPT_MAX_CHARS,
  );
});

test("strips citation markers from assistant excerpts", () => {
  const batch = select([
    user("u1", "ask"),
    assistant("a1", "Revenue grew [citation:c2] last year 【citation:c3】."),
  ]);
  assert.ok(batch);
  const text = batch.assistantExcerpts[0]!.text;
  assert.ok(!text.includes("citation"));
  assert.ok(text.includes("Revenue grew"));
});

test("a single BYOK user turn taints the whole batch", () => {
  const byok = select([
    user("u1", "a", { llmExecutionMode: "GLOBAL" }),
    user("u2", "b", { llmExecutionMode: "BYOK" }),
  ]);
  assert.ok(byok);
  assert.equal(byok.byok, true);

  const global = select([
    user("u1", "a", { llmExecutionMode: "GLOBAL" }),
    user("u2", "b", { llmExecutionMode: "GLOBAL" }),
  ]);
  assert.ok(global);
  assert.equal(global.byok, false);
});

test("a missing execution marker counts as BYOK", () => {
  const batch = select([user("u1", "a", {})]);
  assert.ok(batch);
  assert.equal(batch.byok, true);
});

test("a BYOK-governed assistant reply after the cursor taints a GLOBAL batch", () => {
  // u0 (BYOK) is before the cursor; its regenerated reply a1 and a later GLOBAL
  // user message u2 are after it. The reply must not be sent to the platform.
  const u0 = user("u0", "byok turn", { llmExecutionMode: "BYOK" });
  const a1 = assistant("a1", "byok-generated answer");
  const u2 = user("u2", "a global follow-up", { llmExecutionMode: "GLOBAL" });
  const batch = select([u0, a1, u2], {
    cursor: { messageId: "u0", createdAt: new Date(u0.createdAt) },
  });
  assert.ok(batch);
  assert.equal(batch.byok, true);
});

test("the reply opening a new batch after a BYOK user turn is still BYOK", () => {
  // Batch 1 ended on a BYOK user turn; batch 2 opens with that turn's reply,
  // whose governing user turn sits before the cursor.
  const u2 = user("u2", "byok question", { llmExecutionMode: "BYOK" });
  const a2 = assistant("a2", "its answer");
  const u3 = user("u3", "global question", { llmExecutionMode: "GLOBAL" });
  const batch = select([u2, a2, u3], {
    cursor: { messageId: "u2", createdAt: new Date(u2.createdAt) },
  });
  assert.ok(batch);
  assert.equal(batch.byok, true);
});

test("memory-extract-after between a BYOK user turn and its reply still taints", () => {
  const u1 = user("u1", "byok question", { llmExecutionMode: "BYOK" });
  const a1 = assistant("a1", "its answer");
  // The boundary falls after the BYOK user turn but before its reply, so only
  // the reply is in the window — yet it is still governed by a BYOK turn.
  const boundary = new Date(u1.createdAt);
  const batch = select([u1, a1], { memoryExtractAfter: boundary });
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.id),
    [],
  );
  assert.equal(batch.byok, true);
});

test("honours the cursor and the memory-extract-after boundary", () => {
  const m1 = user("u1", "before cursor");
  const m2 = user("u2", "after cursor");
  const byCursor = select([m1, m2], {
    cursor: { messageId: "u1", createdAt: new Date(m1.createdAt) },
  });
  assert.ok(byCursor);
  assert.deepEqual(
    byCursor.userMessages.map((m) => m.text),
    ["after cursor"],
  );

  const boundary = new Date(m1.createdAt);
  const byExtractAfter = select([m1, m2], { memoryExtractAfter: boundary });
  assert.ok(byExtractAfter);
  assert.deepEqual(
    byExtractAfter.userMessages.map((m) => m.text),
    ["after cursor"],
  );
});

test("caps the window at 30 messages", () => {
  const many: MessageRecord[] = [];
  for (let i = 0; i < 40; i++) many.push(user(`u${i}`, `m${i}`));
  const batch = select(many);
  assert.ok(batch);
  assert.equal(batch.userMessages.length, MAX_BATCH_MESSAGES);
  assert.equal(batch.last.id, "u29");
});

test("the character budget stops the window, and the cursor stops with it", () => {
  const size = 3000;
  const fit = Math.floor(MAX_BATCH_CONVERSATION_CHARS / size); // 8
  const many: MessageRecord[] = [];
  for (let i = 0; i < fit + 4; i++) many.push(user(`u${i}`, "x".repeat(size)));

  const first = select(many);
  assert.ok(first);
  assert.equal(first.userMessages.length, fit);
  assert.equal(first.last.id, `u${fit - 1}`);

  // The next batch resumes from the first message the budget excluded.
  const second = select(many, {
    cursor: { messageId: first.last.id, createdAt: first.last.createdAt },
  });
  assert.ok(second);
  assert.equal(second.userMessages[0]!.id, `u${fit}`);
});

test("buildExtractionBatch wires injected loaders", async () => {
  const m1 = user("u1", "hello");
  const batch = await buildExtractionBatch("thread", {
    loadMessages: async () => [m1],
    loadMemoryExtractAfter: async () => null,
    loadCursor: async () => null,
    loadActiveAssistantMessageId: async () => null,
    loadThreadOwnerId: async () => "user",
  });
  assert.ok(batch);
  assert.deepEqual(
    batch.userMessages.map((m) => m.text),
    ["hello"],
  );
});

test("buildExtractionBatch passes the read-from boundary to the loader", async () => {
  const floor = new Date("2026-06-01T00:00:00.000Z");
  const cursorAt = new Date("2026-06-02T00:00:00.000Z");
  let seen: Date | null | undefined;
  await buildExtractionBatch("thread", {
    loadMessages: async (_threadId, readFrom) => {
      seen = readFrom;
      return [];
    },
    loadMemoryExtractAfter: async () => floor,
    loadCursor: async () => ({ messageId: "u1", createdAt: cursorAt }),
    loadActiveAssistantMessageId: async () => null,
    loadThreadOwnerId: async () => "user",
  });
  // The loader is told to read from the later of the floor and the cursor.
  assert.equal(seen?.getTime(), cursorAt.getTime());
});

test("a user turn authored by someone other than the owner taints the batch", () => {
  const owner = user("u1", "my own note");
  const foreign = message({
    id: "u2",
    role: "user",
    content: "posted by a colleague while shared",
    createdBy: "colleague",
    metadata: { llmExecutionMode: "GLOBAL" },
  });
  const batch = select([owner, foreign], { threadOwnerUserId: "user" });
  assert.ok(batch);
  assert.equal(batch.foreignAuthor, true);
  // Isolated from BYOK: the foreign turn ran on the platform, yet is still tainted.
  assert.equal(batch.byok, false);
});

test("a null author counts as foreign", () => {
  const batch = select(
    [
      message({
        id: "u1",
        role: "user",
        content: "no author",
        createdBy: null,
      }),
    ],
    { threadOwnerUserId: "user" },
  );
  assert.ok(batch);
  assert.equal(batch.foreignAuthor, true);
});

test("a reply governed by a foreign user turn taints a batch of only the reply", () => {
  // The foreign user turn sits before the cursor; only its reply is in the
  // window, but the reply must not be sent on the owner's behalf.
  const foreignUser = message({
    id: "u1",
    role: "user",
    content: "colleague question",
    createdBy: "colleague",
    metadata: { llmExecutionMode: "GLOBAL" },
  });
  const reply = assistant("a1", "the answer");
  const batch = select([foreignUser, reply], {
    threadOwnerUserId: "user",
    cursor: { messageId: "u1", createdAt: new Date(foreignUser.createdAt) },
  });
  assert.ok(batch);
  assert.equal(batch.foreignAuthor, true);
});

test("the owner's own turns are not foreign", () => {
  const batch = select(
    [user("u1", "my note"), assistant("a1", "ok"), user("u2", "another note")],
    { threadOwnerUserId: "user" },
  );
  assert.ok(batch);
  assert.equal(batch.foreignAuthor, false);
});

test("a user turn and its same-timestamp reply keep the user governing the reply", () => {
  // The reply shares the user turn's timestamp and has an id that sorts first;
  // the governance order must still place the user before the reply so a BYOK
  // user turn taints its reply.
  const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, 5)).toISOString();
  const byokUser = message({
    id: "zzz-user",
    role: "user",
    content: "byok ask",
    createdAt: ts,
    metadata: { llmExecutionMode: "BYOK" },
  });
  const reply = message({
    id: "aaa-reply",
    role: "assistant",
    content: "byok answer",
    createdAt: ts,
  });
  const batch = select([byokUser, reply]);
  assert.ok(batch);
  assert.equal(batch.byok, true);
});
