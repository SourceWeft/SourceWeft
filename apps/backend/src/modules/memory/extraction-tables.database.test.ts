import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_cursor");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function addThread() {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Cursor test",
    slug: workspaceId,
  });
  const id = randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    teamId,
    workspaceId,
    title: "Cursor test",
  });
  return id;
}

test("a cursor starts with no attempts, no retry time and no error", async () => {
  const threadId = await addThread();
  await schema.db.insert(schema.memoryExtractionCursors).values({
    threadId,
    userId: randomUUID(),
    processedMessageId: randomUUID(),
    processedMessageCreatedAt: new Date(),
  });
  const [row] = await schema.db
    .select()
    .from(schema.memoryExtractionCursors)
    .where(eq(schema.memoryExtractionCursors.threadId, threadId));
  expect(row!.attempts).toBe(0);
  expect(row!.nextAttemptAt).toBeNull();
  expect(row!.lastErrorCode).toBeNull();
});

test("a chat has at most one cursor", async () => {
  const threadId = await addThread();
  const values = {
    threadId,
    userId: randomUUID(),
    processedMessageId: randomUUID(),
    processedMessageCreatedAt: new Date(),
  };
  await schema.db.insert(schema.memoryExtractionCursors).values(values);
  await expect(
    schema.db.insert(schema.memoryExtractionCursors).values(values),
  ).rejects.toThrow();
});

test("a cursor needs an existing chat and goes with it", async () => {
  await expect(
    schema.db.insert(schema.memoryExtractionCursors).values({
      threadId: randomUUID(),
      userId: randomUUID(),
      processedMessageId: randomUUID(),
      processedMessageCreatedAt: new Date(),
    }),
  ).rejects.toThrow();
  const threadId = await addThread();
  await schema.db.insert(schema.memoryExtractionCursors).values({
    threadId,
    userId: randomUUID(),
    processedMessageId: randomUUID(),
    processedMessageCreatedAt: new Date(),
  });
  await schema.db.delete(schema.threads).where(eq(schema.threads.id, threadId));
  const rows = await schema.db
    .select()
    .from(schema.memoryExtractionCursors)
    .where(eq(schema.memoryExtractionCursors.threadId, threadId));
  expect(rows).toEqual([]);
});

test("a call record may exist without a chat and is indexed by user and time", async () => {
  const userId = randomUUID();
  await schema.db
    .insert(schema.memoryExtractionCalls)
    .values({ id: randomUUID(), userId });
  const rows = await schema.db
    .select()
    .from(schema.memoryExtractionCalls)
    .where(eq(schema.memoryExtractionCalls.userId, userId));
  expect(rows).toHaveLength(1);
  expect(rows[0]!.threadId).toBeNull();
  const index = await schema.database.query(
    `select indexdef from pg_indexes where indexname = 'memory_extraction_calls_user_created_idx'`,
  );
  expect(index.rows[0].indexdef).toContain("(user_id, created_at)");
});
