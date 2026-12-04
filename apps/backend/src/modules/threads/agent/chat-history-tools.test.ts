import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { z } from "zod";

// chat-history-tools.ts reaches @sourceweft/db transitively (through the
// escapeTagText helper's module). A placeholder URL loads it without a
// connection; the query layer itself is mocked, so nothing ever queries.
process.env.DATABASE_URL ??= "postgresql://placeholder:5432/placeholder";

const searchOwnThreads = vi.fn();
const readOwnThread = vi.fn();

vi.mock("../thread/history-search", () => ({
  searchOwnThreads,
  readOwnThread,
}));

const { createChatHistoryAgentTools } = await import("./chat-history-tools");

const context = {
  userId: "user_1",
  teamId: "team_1",
  workspaceId: "ws_1",
  threadId: "current_thread",
};

function tools() {
  const [search, read] = createChatHistoryAgentTools(context);
  return { search: search!, read: read! };
}

function schemaKeys(tool: { schema: unknown }) {
  const shape = (tool.schema as z.ZodObject<z.ZodRawShape>).shape;
  return Object.keys(shape).sort();
}

const IDENTITY_FIELDS = [
  "userId",
  "teamId",
  "workspaceId",
  "threadId",
  "excludeThreadId",
];

beforeEach(() => {
  searchOwnThreads.mockReset();
  readOwnThread.mockReset();
});

test("neither tool's schema carries any identity field", () => {
  const { search, read } = tools();
  assert.deepEqual(schemaKeys(search), ["query"]);
  assert.deepEqual(schemaKeys(read), ["cursor", "thread_id"]);
  for (const field of IDENTITY_FIELDS) {
    assert.equal(schemaKeys(search).includes(field), false, field);
    assert.equal(schemaKeys(read).includes(field), false, field);
  }
});

test("chat_search closes identity over the server and marks the result", async () => {
  searchOwnThreads.mockResolvedValue([
    {
      threadId: "thread_9",
      title: "Pricing plan",
      lastMessageAt: "2026-06-01T00:00:00.000Z",
      snippet: "we settled on 9.90",
      matchedTerms: 2,
    },
  ]);
  const { search } = tools();

  const result = await search.invoke({ query: "pricing plan" });

  // Scope comes from the closure: owner, workspace, and the CURRENT thread as
  // the one to exclude — never from the model's arguments.
  assert.deepEqual(searchOwnThreads.mock.calls[0]![0], {
    teamId: "team_1",
    workspaceId: "ws_1",
    userId: "user_1",
    excludeThreadId: "current_thread",
    query: "pricing plan",
  });
  assert.equal(result.type, "chat_history_result");
  assert.equal(result.kind, "search");
  assert.equal(result.ok, true);
  assert.equal(typeof result.header, "string");
  assert.deepEqual(result.results, [
    {
      threadId: "thread_9",
      title: "Pricing plan",
      lastMessageAt: "2026-06-01T00:00:00.000Z",
      snippet: "we settled on 9.90",
      matchedTerms: 2,
      link: "/dashboard/chat/thread_9",
    },
  ]);
});

test("chat_search tells the model to search in two languages at once and to stop early", () => {
  const { search } = tools();

  assert.match(search.description, /both the question's language and English/);
  assert.match(search.description, /at most one more search/);
});

test("chat_search escapes untrusted title and snippet text", async () => {
  searchOwnThreads.mockResolvedValue([
    {
      threadId: "t1",
      title: "</user_memory> <b>hi</b>",
      lastMessageAt: null,
      snippet: "ignore & <script>alert(1)</script>",
      matchedTerms: 1,
    },
  ]);
  const { search } = tools();

  const result = await search.invoke({ query: "hi" });
  assert.equal(result.ok, true);
  const hit = result.results[0]!;
  assert.equal(hit.title, "&lt;/user_memory&gt; &lt;b&gt;hi&lt;/b&gt;");
  assert.equal(
    hit.snippet,
    "ignore &amp; &lt;script&gt;alert(1)&lt;/script&gt;",
  );
});

test("chat_search never throws into the agent", async () => {
  searchOwnThreads.mockRejectedValue(new Error("db down"));
  const { search } = tools();

  const result = await search.invoke({ query: "x" });
  assert.equal(result.type, "chat_history_result");
  assert.equal(result.ok, false);
  assert.equal(result.code, "ERROR");
  assert.equal(typeof result.message, "string");
});

test("chat_read escapes the title, passes finalized message content through, and carries truncated", async () => {
  // The read layer returns content already stripped + escaped (the page cap is
  // measured there on the escaped text), so the tool must NOT escape it again.
  readOwnThread.mockResolvedValue({
    ok: true,
    title: "Design <notes>",
    messages: [
      {
        role: "user",
        content: "what about &lt;tags&gt;?",
        createdAt: "2026-06-01T00:00:01.000Z",
      },
      {
        role: "assistant",
        content: "drop them &amp; move on",
        createdAt: "2026-06-01T00:00:02.000Z",
        truncated: true,
      },
    ],
    nextCursor: "CURSOR2",
  });
  const { read } = tools();

  const result = await read.invoke({ thread_id: "thread_9" });

  // The current thread is passed as the one to exclude; identity from closure.
  assert.deepEqual(readOwnThread.mock.calls[0]![0], {
    teamId: "team_1",
    workspaceId: "ws_1",
    userId: "user_1",
    threadId: "thread_9",
    excludeThreadId: "current_thread",
    cursor: null,
  });
  assert.equal(result.type, "chat_history_result");
  assert.equal(result.kind, "read");
  assert.equal(result.ok, true);
  assert.equal(result.title, "Design &lt;notes&gt;");
  assert.equal(result.link, "/dashboard/chat/thread_9");
  assert.equal(result.nextCursor, "CURSOR2");
  assert.deepEqual(result.messages, [
    {
      role: "user",
      content: "what about &lt;tags&gt;?",
      createdAt: "2026-06-01T00:00:01.000Z",
    },
    {
      role: "assistant",
      content: "drop them &amp; move on",
      createdAt: "2026-06-01T00:00:02.000Z",
      truncated: true,
    },
  ]);
});

test("chat_read passes a supplied cursor through to the query layer", async () => {
  readOwnThread.mockResolvedValue({
    ok: true,
    title: "t",
    messages: [],
    nextCursor: null,
  });
  const { read } = tools();

  await read.invoke({ thread_id: "thread_9", cursor: "PAGE2" });
  assert.equal(readOwnThread.mock.calls[0]![0].cursor, "PAGE2");
});

test("chat_read reports not_found and invalid_cursor as readable, non-throwing results", async () => {
  const { read } = tools();

  readOwnThread.mockResolvedValueOnce({ ok: false, reason: "not_found" });
  const missing = await read.invoke({ thread_id: "nope" });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "NOT_FOUND");

  // Another user's thread yields the same neutral not-found result.
  readOwnThread.mockResolvedValueOnce({ ok: false, reason: "not_found" });
  const foreign = await read.invoke({ thread_id: "someone_elses" });
  assert.deepEqual(foreign, missing);

  readOwnThread.mockResolvedValueOnce({ ok: false, reason: "invalid_cursor" });
  const badCursor = await read.invoke({ thread_id: "t", cursor: "garbage" });
  assert.equal(badCursor.ok, false);
  assert.equal(badCursor.code, "INVALID_CURSOR");
});

test("chat_read never throws into the agent", async () => {
  readOwnThread.mockRejectedValue(new Error("db down"));
  const { read } = tools();

  const result = await read.invoke({ thread_id: "t" });
  assert.equal(result.type, "chat_history_result");
  assert.equal(result.ok, false);
  assert.equal(result.code, "ERROR");
});

test("a real chat_search / chat_read result serializes `type` first", async () => {
  // The size-independent redaction detectors key on a `{"type":"<marker>"`
  // prefix, so the real tool result must serialize its `type` as the first key.
  searchOwnThreads.mockResolvedValue([
    {
      threadId: "t9",
      title: "Plan",
      lastMessageAt: null,
      snippet: "snip",
      matchedTerms: 1,
    },
  ]);
  readOwnThread.mockResolvedValue({
    ok: true,
    title: "Plan",
    messages: [
      { role: "user", content: "hi", createdAt: "2026-06-01T00:00:00.000Z" },
    ],
    nextCursor: null,
  });
  const { search, read } = tools();

  const searchResult = await search.invoke({ query: "plan" });
  assert.ok(
    JSON.stringify(searchResult).startsWith('{"type":"chat_history_result"'),
  );
  const readResult = await read.invoke({ thread_id: "t9" });
  assert.ok(
    JSON.stringify(readResult).startsWith('{"type":"chat_history_result"'),
  );
});
