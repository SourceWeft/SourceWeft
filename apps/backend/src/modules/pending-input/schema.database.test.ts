import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let schema: typeof import("@sourceweft/db");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("pending_input");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

/** The violated constraint's name, or null when the statement went through. */
async function violation(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; code?: string } })
      .cause;
    return cause?.constraint ?? cause?.code ?? "error";
  }
}

type Conversation = { teamId: string; workspaceId: string; threadId: string };

async function conversation(): Promise<Conversation> {
  const teamId = randomUUID();
  const workspaceId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Pending input",
    slug: workspaceId,
  });
  const threadId = randomUUID();
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId,
    workspaceId,
    title: "Pending input",
    createdBy: "owner-1",
  });
  return { teamId, workspaceId, threadId };
}

function pendingInput(
  chat: Conversation,
  overrides: Partial<typeof schema.threadPendingInputs.$inferInsert> = {},
) {
  const row = {
    id: randomUUID() as string,
    ...chat,
    authorUserId: "owner-1",
    runKey: randomUUID(),
    ...overrides,
  };
  return schema.db.insert(schema.threadPendingInputs).values(row).then(
    () => row,
  );
}

function rows(threadId: string) {
  return schema.db
    .select()
    .from(schema.threadPendingInputs)
    .where(eq(schema.threadPendingInputs.threadId, threadId));
}

test("a pending input marked steered without a steered run id violates the check", async () => {
  const chat = await conversation();
  assert.equal(
    await violation(() =>
      pendingInput(chat, { status: "steered", steeredRunId: null }),
    ),
    "thread_pending_inputs_steered_run_check",
  );
});

test("a pending input marked started without a started run id violates the check", async () => {
  const chat = await conversation();
  assert.equal(
    await violation(() =>
      pendingInput(chat, { status: "started", startedRunId: null }),
    ),
    "thread_pending_inputs_started_run_check",
  );
});

test("the status column only accepts the documented vocabulary", async () => {
  const chat = await conversation();
  assert.equal(
    await violation(() => pendingInput(chat, { status: "queued" as never })),
    "thread_pending_inputs_status_check",
  );
  for (const status of [
    "pending",
    "starting",
    "cancelled",
  ] as const)
    assert.equal(
      await violation(() =>
        pendingInput(chat, { status, runKey: randomUUID() }),
      ),
      null,
    );
});

test("a repeated run key in the same team and workspace violates the unique constraint", async () => {
  const chat = await conversation();
  const runKey = randomUUID();
  await pendingInput(chat, { runKey });
  assert.equal(
    await violation(() => pendingInput(chat, { runKey })),
    "thread_pending_inputs_run_key_uq",
  );
  // A different team/workspace may reuse the same run key.
  const other = await conversation();
  await pendingInput(other, { runKey });
});

test("deleting the thread removes its pending inputs", async () => {
  const chat = await conversation();
  await pendingInput(chat);
  await pendingInput(chat);
  assert.equal((await rows(chat.threadId)).length, 2);

  await schema.db
    .delete(schema.threads)
    .where(eq(schema.threads.id, chat.threadId));

  assert.equal((await rows(chat.threadId)).length, 0);
});
