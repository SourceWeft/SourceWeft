import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

let isolated:
  | Awaited<ReturnType<typeof createIsolatedTestDatabase>>
  | undefined;
let schema: typeof import("@sourceweft/db");
let calls: typeof import("./calls");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_calls");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  calls = await import("./calls");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function freshThread() {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Calls test",
    slug: workspaceId,
  });
  const threadId = randomUUID();
  await schema.db
    .insert(schema.threads)
    .values({ id: threadId, teamId, workspaceId, title: "Calls test" });
  return threadId;
}

async function seedCall(userId: string, threadId: string, createdAt: Date) {
  await schema.db
    .insert(schema.memoryExtractionCalls)
    .values({ id: randomUUID(), userId, threadId, createdAt });
}

async function countCalls(userId: string) {
  const rows = await schema.db
    .select()
    .from(schema.memoryExtractionCalls)
    .where(eq(schema.memoryExtractionCalls.userId, userId));
  return rows.length;
}

test("a reservation under the limit records one call", async () => {
  const threadId = await freshThread();
  const userId = randomUUID();
  const result = await calls.reserveExtractionCall({
    userId,
    threadId,
    since: new Date(Date.now() - 24 * 60 * 60 * 1000),
    limit: 20,
  });
  expect(result.allowed).toBe(true);
  expect(await countCalls(userId)).toBe(1);
});

test("a reservation at the limit is refused and records nothing", async () => {
  const threadId = await freshThread();
  const userId = randomUUID();
  const now = Date.now();
  const oldest = new Date(now - 10 * 60 * 60 * 1000);
  await seedCall(userId, threadId, oldest);
  for (let i = 1; i < 3; i++) {
    await seedCall(userId, threadId, new Date(now - i * 60 * 1000));
  }
  const result = await calls.reserveExtractionCall({
    userId,
    threadId,
    since: new Date(now - 24 * 60 * 60 * 1000),
    limit: 3,
  });
  expect(result.allowed).toBe(false);
  expect(result.oldest?.getTime()).toBe(oldest.getTime());
  expect(await countCalls(userId)).toBe(3);
});

test("calls older than the window are not counted", async () => {
  const threadId = await freshThread();
  const userId = randomUUID();
  const now = Date.now();
  // Three calls but all older than the 24h window.
  for (let i = 0; i < 3; i++) {
    await seedCall(userId, threadId, new Date(now - (25 + i) * 60 * 60 * 1000));
  }
  const result = await calls.reserveExtractionCall({
    userId,
    threadId,
    since: new Date(now - 24 * 60 * 60 * 1000),
    limit: 3,
  });
  expect(result.allowed).toBe(true);
  expect(await countCalls(userId)).toBe(4);
});

test("another member's calls do not count toward this member's cap", async () => {
  const threadId = await freshThread();
  const userId = randomUUID();
  const other = randomUUID();
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    await seedCall(other, threadId, new Date(now - i * 60 * 1000));
  }
  const result = await calls.reserveExtractionCall({
    userId,
    threadId,
    since: new Date(now - 24 * 60 * 60 * 1000),
    limit: 3,
  });
  expect(result.allowed).toBe(true);
  const [mine] = await schema.db
    .select()
    .from(schema.memoryExtractionCalls)
    .where(
      and(
        eq(schema.memoryExtractionCalls.userId, userId),
        eq(schema.memoryExtractionCalls.threadId, threadId),
      ),
    );
  expect(mine).toBeDefined();
});
