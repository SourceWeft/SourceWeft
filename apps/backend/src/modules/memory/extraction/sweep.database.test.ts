import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let sweep: typeof import("./sweep");
const originalUrl = process.env.DATABASE_URL;

const NOW = new Date("2026-12-01T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_sweep");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  sweep = await import("./sweep");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

beforeEach(async () => {
  await schema.db.delete(schema.memoryExtractionCalls);
  await schema.db.delete(schema.userMemories);
  await schema.db.delete(schema.threads);
  await schema.db.delete(schema.workspaces);
});

type ThreadOpts = {
  idleMinutes?: number;
  origin?: "user" | "scheduled_task";
  parentThreadId?: string | null;
  visibility?: "private" | "workspace";
  memoryEnabled?: boolean;
  workspaceMemoryEnabled?: boolean;
  extractAfter?: Date;
  userMessageAt?: Date | null;
};

async function seedThread(opts: ThreadOpts = {}) {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Sweep",
    slug: workspaceId,
    memoryEnabled: opts.workspaceMemoryEnabled ?? true,
  });
  const threadId = randomUUID();
  const idle = minutesAgo(opts.idleMinutes ?? 11);
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId,
    workspaceId,
    title: "Sweep",
    createdBy: "user-1",
    origin: (opts.origin ?? "user") as never,
    parentThreadId: opts.parentThreadId ?? null,
    visibility: (opts.visibility ?? "private") as never,
    memoryEnabled: opts.memoryEnabled ?? true,
    memoryExtractAfter: opts.extractAfter ?? daysAgo(1),
    lastMessageAt: idle,
  });
  if (opts.userMessageAt !== null) {
    await seedMessage(
      threadId,
      teamId,
      workspaceId,
      opts.userMessageAt ?? idle,
    );
  }
  return { threadId, teamId, workspaceId };
}

async function seedMessage(
  threadId: string,
  teamId: string,
  workspaceId: string,
  createdAt: Date,
) {
  const id = randomUUID();
  await schema.db.insert(schema.messages).values({
    id,
    teamId,
    workspaceId,
    threadId,
    role: "user",
    content: "hello",
    createdAt,
  } as never);
  return id;
}

const ids = async () =>
  (await sweep.selectDueMemoryThreads(NOW)).map((r) => r.threadId);

test("idle 9 minutes is not chosen, 11 minutes is", async () => {
  const nine = await seedThread({ idleMinutes: 9 });
  const eleven = await seedThread({ idleMinutes: 11 });
  const chosen = await ids();
  expect(chosen).toContain(eleven.threadId);
  expect(chosen).not.toContain(nine.threadId);
});

test("an active run excludes the thread", async () => {
  const t = await seedThread();
  await schema.db.insert(schema.chatThreadRuns).values({
    id: randomUUID(),
    teamId: t.teamId,
    workspaceId: t.workspaceId,
    threadId: t.threadId,
    userId: "user-1",
    idempotencyKey: randomUUID(),
    mode: "send",
    streamKey: randomUUID(),
    status: "running",
  } as never);
  expect(await ids()).not.toContain(t.threadId);
});

test("messages older than memory_extract_after are excluded", async () => {
  const t = await seedThread({
    extractAfter: minutesAgo(5),
    userMessageAt: minutesAgo(30),
  });
  expect(await ids()).not.toContain(t.threadId);
});

test("shared, sub-agent, scheduled and switched-off threads are excluded", async () => {
  const parent = await seedThread();
  const shared = await seedThread({ visibility: "workspace" });
  const sub = await seedThread({ parentThreadId: parent.threadId });
  const scheduled = await seedThread({ origin: "scheduled_task" });
  const off = await seedThread({ memoryEnabled: false });
  const wsOff = await seedThread({ workspaceMemoryEnabled: false });
  const chosen = await ids();
  expect(chosen).toContain(parent.threadId);
  for (const t of [shared, sub, scheduled, off, wsOff]) {
    expect(chosen).not.toContain(t.threadId);
  }
});

test("a cursor already at the last user message excludes the thread", async () => {
  const t = await seedThread({ userMessageAt: minutesAgo(30) });
  await schema.db.insert(schema.memoryExtractionCursors).values({
    threadId: t.threadId,
    userId: "user-1",
    processedMessageId: randomUUID(),
    processedMessageCreatedAt: minutesAgo(30),
  });
  expect(await ids()).not.toContain(t.threadId);
});

test("a cursor with a future nextAttemptAt excludes the thread; a past one does not", async () => {
  const future = await seedThread();
  const past = await seedThread();
  for (const [t, at] of [
    [future, new Date(NOW.getTime() + 60_000)],
    [past, new Date(NOW.getTime() - 60_000)],
  ] as const) {
    await schema.db.insert(schema.memoryExtractionCursors).values({
      threadId: t.threadId,
      userId: "user-1",
      processedMessageId: "",
      processedMessageCreatedAt: new Date(0),
      nextAttemptAt: at,
    });
  }
  const chosen = await ids();
  expect(chosen).not.toContain(future.threadId);
  expect(chosen).toContain(past.threadId);
});

test("at most 100 are chosen, oldest idle first", async () => {
  const first = await seedThread({ idleMinutes: 500 });
  for (let i = 0; i < 100; i += 1) {
    await seedThread({ idleMinutes: 20 + (i % 10) });
  }
  const rows = await sweep.selectDueMemoryThreads(NOW);
  expect(rows).toHaveLength(100);
  expect(rows[0]?.threadId).toBe(first.threadId);
});

test("a missing profile queues nothing and writes no cursor", async () => {
  await seedThread();
  const enqueued: unknown[] = [];
  const count = await sweep.scheduleDueMemoryExtractions(NOW, {
    resolveProfile: async () => null,
    enqueue: async (p) => void enqueued.push(p),
  });
  expect(count).toBe(0);
  expect(enqueued).toHaveLength(0);
  expect(
    await schema.db.select().from(schema.memoryExtractionCursors),
  ).toHaveLength(0);
});

test("purges delete exactly the old rows", async () => {
  const userId = "user-1";
  const mk = (deletedAt: Date | null) => ({
    id: randomUUID(),
    userId,
    scope: "user" as never,
    content: "x",
    origin: "manual" as never,
    deletedAt,
  });
  const old = mk(daysAgo(31));
  const recent = mk(daysAgo(29));
  const live = mk(null);
  await schema.db.insert(schema.userMemories).values([old, recent, live]);
  expect(await sweep.purgeSoftDeletedMemories(NOW)).toBe(1);
  const left = (await schema.db.select().from(schema.userMemories)).map(
    (r) => r.id,
  );
  expect(left.sort()).toEqual([recent.id, live.id].sort());

  await schema.db.insert(schema.memoryExtractionCalls).values([
    { id: "old", userId, createdAt: daysAgo(3) },
    { id: "new", userId, createdAt: daysAgo(1) },
  ]);
  expect(await sweep.purgeOldExtractionCalls(NOW)).toBe(1);
  const calls = await schema.db.select().from(schema.memoryExtractionCalls);
  expect(calls.map((c) => c.id)).toEqual(["new"]);
});
