import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let history: typeof import("./history-search");
const originalUrl = process.env.DATABASE_URL;

const OWNER = "owner-1";
const OTHER = "other-1";
const CURRENT = "current-thread";

// Deterministic, ordered timestamps (and some deliberately identical ones).
const at = (seconds: number) => new Date(Date.UTC(2026, 5, 1, 0, 0, seconds));

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("chat_history");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  history = await import("./history-search");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

beforeEach(async () => {
  await schema.db.delete(schema.messages);
  await schema.db.delete(schema.threads);
  await schema.db.delete(schema.workspaces);
});

async function seedWorkspace(): Promise<{
  teamId: string;
  workspaceId: string;
}> {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "W",
    slug: workspaceId,
  });
  return { teamId, workspaceId };
}

async function seedThread(input: {
  teamId: string;
  workspaceId: string;
  id?: string;
  createdBy?: string | null;
  origin?:
    "user" | "subagent" | "scheduled" | "assistant_router" | "assistant_ticket";
  visibility?: "private" | "workspace" | "public_link";
  parentThreadId?: string | null;
  archived?: boolean;
  title?: string;
  lastMessageAt?: Date | null;
}): Promise<string> {
  const id = input.id ?? randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    teamId: input.teamId,
    workspaceId: input.workspaceId,
    title: input.title ?? "Untitled",
    createdBy: input.createdBy === undefined ? OWNER : input.createdBy,
    origin: input.origin ?? "user",
    visibility: input.visibility ?? "private",
    parentThreadId: input.parentThreadId ?? null,
    archived: input.archived ?? false,
    lastMessageAt: input.lastMessageAt ?? at(0),
  });
  return id;
}

async function seedMessage(input: {
  teamId: string;
  workspaceId: string;
  threadId: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  id?: string;
  parentMessageId?: string | null;
  isError?: boolean;
  createdBy?: string | null;
  at: Date;
}): Promise<string> {
  const id = input.id ?? randomUUID();
  await schema.db.insert(schema.messages).values({
    id,
    teamId: input.teamId,
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    role: input.role,
    content: input.content,
    parentMessageId: input.parentMessageId ?? null,
    createdBy: input.createdBy === undefined ? OWNER : input.createdBy,
    metadata: input.isError ? { isError: true } : {},
    createdAt: input.at,
  });
  return id;
}

function search(scope: { teamId: string; workspaceId: string }, query: string) {
  return history.searchOwnThreads({
    teamId: scope.teamId,
    workspaceId: scope.workspaceId,
    userId: OWNER,
    excludeThreadId: CURRENT,
    query,
  });
}

function read(
  scope: { teamId: string; workspaceId: string },
  threadId: string,
  cursor?: string | null,
) {
  return history.readOwnThread({
    teamId: scope.teamId,
    workspaceId: scope.workspaceId,
    userId: OWNER,
    threadId,
    excludeThreadId: CURRENT,
    cursor,
  });
}

// ---------------------------------------------------------------------------
// Scope / isolation
// ---------------------------------------------------------------------------

test("another user's threads — private, workspace-visible and public — are never found or read", async () => {
  const ws = await seedWorkspace();
  for (const visibility of ["private", "workspace", "public_link"] as const) {
    const id = await seedThread({
      ...ws,
      createdBy: OTHER,
      visibility,
      title: `secret ${visibility}`,
    });
    await seedMessage({
      ...ws,
      threadId: id,
      role: "user",
      content: "needle in someone else's chat",
      createdBy: OTHER,
      at: at(1),
    });
    const result = await read(ws, id);
    expect(result).toEqual({ ok: false, reason: "not_found" });
  }
  expect(await search(ws, "needle")).toEqual([]);
  expect(await search(ws, "secret")).toEqual([]);
});

test("a chat in another workspace, even the same owner's, is out of scope", async () => {
  const here = await seedWorkspace();
  const elsewhere = await seedWorkspace();
  const foreign = await seedThread({
    ...elsewhere,
    createdBy: OWNER,
    title: "elsewhere",
  });
  await seedMessage({
    ...elsewhere,
    threadId: foreign,
    role: "user",
    content: "budget planning across orgs",
    at: at(1),
  });
  expect(await search(here, "budget")).toEqual([]);
  expect(await read(here, foreign)).toEqual({ ok: false, reason: "not_found" });
});

test("sub-agent, scheduled and assistant chats are out of scope", async () => {
  const ws = await seedWorkspace();
  for (const origin of [
    "subagent",
    "scheduled",
    "assistant_router",
    "assistant_ticket",
  ] as const) {
    const id = await seedThread({ ...ws, origin, title: `${origin} chat` });
    await seedMessage({
      ...ws,
      threadId: id,
      role: "user",
      content: "automated budget note",
      at: at(1),
    });
    expect(await read(ws, id)).toEqual({ ok: false, reason: "not_found" });
  }
  expect(await search(ws, "budget")).toEqual([]);
});

test("a nested (child) top-level-less chat is out of scope", async () => {
  const ws = await seedWorkspace();
  const parent = await seedThread({ ...ws, title: "parent" });
  const child = await seedThread({
    ...ws,
    parentThreadId: parent,
    title: "child branch",
  });
  await seedMessage({
    ...ws,
    threadId: child,
    role: "user",
    content: "branch budget detail",
    at: at(1),
  });
  expect(await search(ws, "branch")).toHaveLength(0);
  expect(await read(ws, child)).toEqual({ ok: false, reason: "not_found" });
});

test("the current chat is excluded from both search and read", async () => {
  const ws = await seedWorkspace();
  await seedThread({ ...ws, id: CURRENT, title: "current budget talk" });
  await seedMessage({
    ...ws,
    threadId: CURRENT,
    role: "user",
    content: "budget for the current chat",
    at: at(1),
  });
  expect(await search(ws, "budget")).toEqual([]);
  expect(await read(ws, CURRENT)).toEqual({ ok: false, reason: "not_found" });
});

test("archived chats are still searchable and readable", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({
    ...ws,
    archived: true,
    title: "archived budget review",
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "the archived budget",
    at: at(1),
  });
  const hits = await search(ws, "budget");
  expect(hits.map((hit) => hit.threadId)).toEqual([id]);
  const page = await read(ws, id);
  expect(page.ok).toBe(true);
});

test("a chat with its own memory switched off is still findable by search", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "memory-off chat" });
  await schema.db
    .update(schema.threads)
    .set({ memoryEnabled: false })
    .where(eq(schema.threads.id, id));
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "budget while memory is off",
    at: at(1),
  });
  const hits = await search(ws, "budget");
  expect(hits.map((hit) => hit.threadId)).toEqual([id]);
});

// ---------------------------------------------------------------------------
// Matching, ranking, limit
// ---------------------------------------------------------------------------

test("two space-separated CJK keywords rank a chat matching both above one matching one", async () => {
  const ws = await seedWorkspace();
  const both = await seedThread({ ...ws, title: "两者", lastMessageAt: at(5) });
  await seedMessage({
    ...ws,
    threadId: both,
    role: "user",
    content: "这是季度报告",
    at: at(1),
  });
  await seedMessage({
    ...ws,
    threadId: both,
    role: "assistant",
    content: "预算已经确定",
    createdBy: null,
    at: at(2),
  });
  const one = await seedThread({ ...ws, title: "其一", lastMessageAt: at(9) });
  await seedMessage({
    ...ws,
    threadId: one,
    role: "user",
    content: "只有季度的数据",
    at: at(3),
  });

  const hits = await search(ws, "季度 预算");
  expect(hits.map((hit) => hit.threadId)).toEqual([both, one]);
  expect(hits[0]!.matchedTerms).toBe(2);
  expect(hits[1]!.matchedTerms).toBe(1);
});

test("ties break by most recent activity, and at most ten chats come back", async () => {
  const ws = await seedWorkspace();
  const ids: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const id = await seedThread({
      ...ws,
      title: `budget ${i}`,
      lastMessageAt: at(i),
    });
    await seedMessage({
      ...ws,
      threadId: id,
      role: "user",
      content: "quarterly budget line",
      at: at(i),
    });
    ids.push(id);
  }
  const hits = await search(ws, "budget");
  expect(hits).toHaveLength(10);
  // All match one term, so order is newest activity first — the last 10 seeded.
  expect(hits.map((hit) => hit.threadId)).toEqual(ids.slice(2).reverse());
});

test("the snippet centres on a matched term and carries a link-ready threadId", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "plans" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content:
      "We reviewed many things and finally the pricing was agreed at nine ninety.",
    createdBy: null,
    at: at(1),
  });
  const [hit] = await search(ws, "pricing");
  expect(hit).toBeDefined();
  expect(hit!.snippet.toLowerCase()).toContain("pricing");
  expect(hit!.threadId).toBe(id);
});

// ---------------------------------------------------------------------------
// Superseded / error / tool / empty filtering
// ---------------------------------------------------------------------------

test("search ignores superseded, tool and error messages", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "plain title" });
  // Superseded user message: the only place "apple" appears.
  const u1 = await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "apple",
    at: at(1),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "banana",
    parentMessageId: u1,
    at: at(2),
  });
  // A tool row and an error assistant turn each holding "mango".
  await seedMessage({
    ...ws,
    threadId: id,
    role: "tool",
    content: "mango tool output",
    at: at(3),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "mango failed",
    createdBy: null,
    isError: true,
    at: at(4),
  });

  expect(await search(ws, "apple")).toEqual([]);
  expect(await search(ws, "mango")).toEqual([]);
  expect((await search(ws, "banana")).map((hit) => hit.threadId)).toEqual([id]);
});

test("read returns only the current version of edited and regenerated messages", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "edits" });
  const u1 = await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "first draft question",
    at: at(1),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "edited question",
    parentMessageId: u1,
    at: at(2),
  });
  const a1 = await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "first answer",
    createdBy: null,
    at: at(3),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "regenerated answer",
    createdBy: null,
    parentMessageId: a1,
    at: at(4),
  });

  const page = await read(ws, id);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(page.messages.map((message) => message.content)).toEqual([
    "edited question",
    "regenerated answer",
  ]);
});

test("read drops tool rows, error turns, empty placeholders and strips citation markers", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "mixed" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "a real question",
    at: at(1),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "tool",
    content: "internal tool payload",
    at: at(2),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "the answer [citation:c1] stands",
    createdBy: null,
    at: at(3),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "   ",
    createdBy: null,
    at: at(4),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "failed turn",
    createdBy: null,
    isError: true,
    at: at(5),
  });

  const page = await read(ws, id);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(page.messages).toEqual([
    {
      role: "user",
      content: "a real question",
      createdAt: at(1).toISOString(),
    },
    {
      role: "assistant",
      content: "the answer stands",
      createdAt: at(3).toISOString(),
    },
  ]);
});

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

test("read paginates without gaps or repeats, even across identical timestamps", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "long chat" });
  const expected: string[] = [];
  // 50 messages; groups of ten share a timestamp, so the (createdAt, id)
  // tiebreak is the only thing fixing their order and keeping pages from
  // overlapping or skipping. Ids ascend with insertion so the single canonical
  // order the reader paginates is exactly this sequence.
  for (let i = 0; i < 50; i += 1) {
    const content = `message-${String(i).padStart(2, "0")}`;
    expected.push(content);
    await seedMessage({
      ...ws,
      id: `msg-${String(i).padStart(2, "0")}`,
      threadId: id,
      role: i % 2 === 0 ? "user" : "assistant",
      content,
      createdBy: i % 2 === 0 ? OWNER : null,
      at: at(Math.floor(i / 10)),
    });
  }

  const seen: string[] = [];
  let cursor: string | null | undefined = undefined;
  let pages = 0;
  do {
    const page = await read(ws, id, cursor);
    expect(page.ok).toBe(true);
    if (!page.ok) break;
    expect(page.messages.length).toBeLessThanOrEqual(20);
    seen.push(...page.messages.map((message) => message.content));
    cursor = page.nextCursor;
    pages += 1;
    expect(pages).toBeLessThan(10);
  } while (cursor);

  // Exact order (deterministic ids), full coverage, and nothing seen twice.
  expect(seen).toEqual(expected);
  expect(new Set(seen).size).toBe(expected.length);
});

test("read stops a page at the character budget", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "big messages" });
  // Three ~5000-char messages: two fit within 12000, the third starts page two.
  for (let i = 0; i < 3; i += 1) {
    await seedMessage({
      ...ws,
      threadId: id,
      role: "user",
      content: `${i}-${"x".repeat(5000)}`,
      at: at(i),
    });
  }
  const first = await read(ws, id);
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(first.messages).toHaveLength(2);
  expect(first.nextCursor).not.toBeNull();

  const second = await read(ws, id, first.nextCursor);
  expect(second.ok).toBe(true);
  if (!second.ok) return;
  expect(second.messages).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
});

// ---------------------------------------------------------------------------
// Read neutrality
// ---------------------------------------------------------------------------

test("read of a missing id and of another user's thread give the identical neutral result", async () => {
  const ws = await seedWorkspace();
  const foreign = await seedThread({
    ...ws,
    createdBy: OTHER,
    title: "theirs",
  });
  await seedMessage({
    ...ws,
    threadId: foreign,
    role: "user",
    content: "their content",
    createdBy: OTHER,
    at: at(1),
  });

  const missing = await read(ws, randomUUID());
  const other = await read(ws, foreign);
  expect(missing).toEqual({ ok: false, reason: "not_found" });
  expect(other).toEqual(missing);
});

test("an invalid cursor is reported, not thrown", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "c" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "hello",
    at: at(1),
  });
  expect(await read(ws, id, "not-a-valid-cursor")).toEqual({
    ok: false,
    reason: "invalid_cursor",
  });
});

// ---------------------------------------------------------------------------
// Citation-marker handling, truncation, limit, NUL bytes
// ---------------------------------------------------------------------------

test("search matches the word 'citation' in real text but not inside a marker", async () => {
  const ws = await seedWorkspace();
  const marker = await seedThread({ ...ws, title: "report A" });
  // The only occurrence of "citation" is inside a citation marker.
  await seedMessage({
    ...ws,
    threadId: marker,
    role: "assistant",
    content: "see the report [citation:src-1]",
    createdBy: null,
    at: at(1),
  });
  const real = await seedThread({ ...ws, title: "report B" });
  await seedMessage({
    ...ws,
    threadId: real,
    role: "user",
    content: "I still need a citation for this",
    at: at(2),
  });

  const hits = await search(ws, "citation");
  expect(hits.map((hit) => hit.threadId)).toEqual([real]);
});

test("read drops a message that is only a citation marker", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "marker only" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "a real question",
    at: at(1),
  });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "assistant",
    content: "[citation:c1]",
    createdBy: null,
    at: at(2),
  });

  const page = await read(ws, id);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(page.messages.map((message) => message.content)).toEqual([
    "a real question",
  ]);
});

test("read truncates a single oversized message to the page character cap", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "huge" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "x".repeat(150_000),
    at: at(1),
  });

  const page = await read(ws, id);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  expect(page.messages).toHaveLength(1);
  expect(page.messages[0]!.content.length).toBeLessThanOrEqual(
    history.CHAT_READ_PAGE_MAX_CHARS,
  );
  expect(page.messages[0]!.truncated).toBe(true);
  // No way to read the rest of a truncated message: the page does not continue.
  expect(page.nextCursor).toBeNull();
});

test("search clamps a non-positive limit instead of erroring", async () => {
  const ws = await seedWorkspace();
  for (let i = 0; i < 3; i += 1) {
    const id = await seedThread({
      ...ws,
      title: `budget ${i}`,
      lastMessageAt: at(i),
    });
    await seedMessage({
      ...ws,
      threadId: id,
      role: "user",
      content: "quarterly budget",
      at: at(i),
    });
  }
  const zero = await history.searchOwnThreads({
    teamId: ws.teamId,
    workspaceId: ws.workspaceId,
    userId: OWNER,
    excludeThreadId: CURRENT,
    query: "budget",
    limit: 0,
  });
  expect(zero).toHaveLength(1);
  const negative = await history.searchOwnThreads({
    teamId: ws.teamId,
    workspaceId: ws.workspaceId,
    userId: OWNER,
    excludeThreadId: CURRENT,
    query: "budget",
    limit: -5,
  });
  expect(negative).toHaveLength(1);
});

test("a NUL byte in the query or the thread id is sanitised, never an error", async () => {
  const ws = await seedWorkspace();
  const id = await seedThread({ ...ws, title: "nul" });
  await seedMessage({
    ...ws,
    threadId: id,
    role: "user",
    content: "the budget plan",
    at: at(1),
  });
  const nul = String.fromCharCode(0);

  // NUL inside a query term is stripped; the rest of the term still searches.
  const hits = await search(ws, `bud${nul}get`);
  expect(hits.map((hit) => hit.threadId)).toEqual([id]);

  // NUL inside a thread id is stripped, so a junk id simply misses.
  expect(await read(ws, `no${nul}pe`)).toEqual({
    ok: false,
    reason: "not_found",
  });
});
