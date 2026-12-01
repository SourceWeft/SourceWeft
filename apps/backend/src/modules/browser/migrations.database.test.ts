import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("browser_schema");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function columns(table: string) {
  const result = await schema.database.query<{ column_name: string }>(
    `select column_name from information_schema.columns
     where table_schema = 'public' and table_name = $1`,
    [table],
  );
  return result.rows.map((row) => row.column_name).sort();
}

async function createThread() {
  const teamId = randomUUID();
  const workspaceId = randomUUID();
  const threadId = randomUUID();
  await schema.database.query(
    'insert into organization (id, name, slug, "createdAt") values ($1, $1, $1, now())',
    [teamId],
  );
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Browser",
    slug: workspaceId,
  });
  await schema.db
    .insert(schema.threads)
    .values({ id: threadId, teamId, workspaceId, title: "Browser" });
  return threadId;
}

async function createDevice() {
  const id = randomUUID();
  await schema.db.insert(schema.browserDevices).values({
    id,
    userId: "user",
    name: "Chrome",
    tokenHash: randomUUID(),
  });
  return id;
}

function invocation(deviceId: string, threadId: string) {
  return {
    id: `${randomUUID()}:call`,
    deviceId,
    userId: "user",
    threadId,
    runId: "run",
    action: "tabs" as const,
    args: {},
    argsHash: "0".repeat(64),
    deadline: new Date(Date.now() + 180_000),
  };
}

test("the migration adds the browser tables and the thread column", async () => {
  expect(await columns("browser_pairings")).toEqual(
    ["challenge", "code_hash", "expires_at", "name", "user_id"].sort(),
  );
  expect(await columns("browser_devices")).toEqual(
    [
      "connection_id",
      "created_at",
      "heartbeat_at",
      "id",
      "name",
      "revoked_at",
      "token_hash",
      "user_id",
    ].sort(),
  );
  // No result column: page content and screenshots are never stored.
  expect(await columns("browser_invocations")).toEqual(
    [
      "action",
      "args",
      "args_hash",
      "created_at",
      "deadline",
      "device_id",
      "error_code",
      "id",
      "run_id",
      "status",
      "thread_id",
      "updated_at",
      "url_redacted",
      "user_id",
    ].sort(),
  );
  expect(await columns("thread_browser_bindings")).toEqual(
    ["created_at", "device_id", "thread_id", "user_id"].sort(),
  );
  expect(await columns("threads")).toContain("browser_used_at");
});

test("an invocation starts pending, may drop its args and has a closed status set", async () => {
  const row = invocation(await createDevice(), await createThread());
  const [inserted] = await schema.db
    .insert(schema.browserInvocations)
    .values(row)
    .returning();
  expect(inserted?.status).toBe("pending");
  for (const status of [
    "accepted",
    "succeeded",
    "failed",
    "cancelled",
    "outcome_unknown",
  ] as const) {
    await schema.db
      .update(schema.browserInvocations)
      .set({ status, args: null })
      .where(eq(schema.browserInvocations.id, row.id));
  }
  await expect(
    schema.database.query(
      "update browser_invocations set status = 'running' where id = $1",
      [row.id],
    ),
  ).rejects.toThrow("browser_invocations_status_check");
});

test("deleting a thread deletes its browser binding and invocations", async () => {
  const deviceId = await createDevice();
  const threadId = await createThread();
  await schema.db
    .insert(schema.threadBrowserBindings)
    .values({ threadId, deviceId, userId: "user" });
  await schema.db
    .insert(schema.browserInvocations)
    .values(invocation(deviceId, threadId));

  await schema.db.delete(schema.threads).where(eq(schema.threads.id, threadId));

  expect(
    await schema.db
      .select()
      .from(schema.threadBrowserBindings)
      .where(eq(schema.threadBrowserBindings.threadId, threadId)),
  ).toEqual([]);
  expect(
    await schema.db
      .select()
      .from(schema.browserInvocations)
      .where(eq(schema.browserInvocations.threadId, threadId)),
  ).toEqual([]);
});
