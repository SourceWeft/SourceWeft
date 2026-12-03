import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * Chat activity records against real PostgreSQL (Issue #828): written with the
 * message, kept when the chat is deleted, removed when the message is taken
 * back or the account goes. Needs a database; runs under
 * vitest.database.config.ts (pnpm test:database).
 */

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let store: typeof import("./store");
let messageRepository: typeof import("../threads/message-repository");
let threadRepository: typeof import("../threads/thread/repository");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("chat_activity");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  store = await import("./store");
  messageRepository = await import("../threads/message-repository");
  threadRepository = await import("../threads/thread/repository");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function conversation(
  origin: "user" | "scheduled" = "user",
  userId: string = randomUUID(),
) {
  const teamId = randomUUID();
  const workspaceId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Chat activity",
    slug: workspaceId,
  });
  const thread = await threadRepository.createThreadRecord({
    teamId,
    workspaceId,
    title: "Chat activity",
    createdBy: userId,
    origin,
  });
  return { teamId, workspaceId, threadId: thread.id, userId };
}

type Conversation = Awaited<ReturnType<typeof conversation>>;

function send(
  chat: Conversation,
  options: { role?: "user" | "assistant"; recordActivity?: boolean } = {},
) {
  return messageRepository.createMessageRecord({
    teamId: chat.teamId,
    workspaceId: chat.workspaceId,
    threadId: chat.threadId,
    role: options.role ?? "user",
    content: "private words",
    createdBy: chat.userId,
    recordActivity: options.recordActivity,
  });
}

function records(userId: string) {
  return schema.db
    .select()
    .from(schema.chatActivity)
    .where(eq(schema.chatActivity.userId, userId));
}

test("a message a person sent is recorded with where and when, and nothing it said", async () => {
  const chat = await conversation();
  const message = await send(chat, { recordActivity: true });

  assert.deepEqual(await records(chat.userId), [
    {
      messageId: message.id,
      userId: chat.userId,
      threadId: chat.threadId,
      teamId: chat.teamId,
      workspaceId: chat.workspaceId,
      threadOrigin: "user",
      sentAt: new Date(message.createdAt),
    },
  ]);
});

test("system-written messages are not recorded", async () => {
  const chat = await conversation("scheduled");
  await send(chat);
  await send(chat, { recordActivity: false });
  await send(chat, { role: "assistant", recordActivity: true });

  assert.deepEqual(await records(chat.userId), []);
});

test("deleting the chat or the workspace keeps the record", async () => {
  const chat = await conversation();
  await send(chat, { recordActivity: true });

  assert.equal(
    await threadRepository.deleteThreadRecord({
      threadId: chat.threadId,
      teamId: chat.teamId,
      workspaceId: chat.workspaceId,
      viewerUserId: chat.userId,
      isContentAdmin: false,
    }),
    true,
  );
  assert.equal((await records(chat.userId)).length, 1);

  await schema.db
    .delete(schema.workspaces)
    .where(eq(schema.workspaces.id, chat.workspaceId));
  assert.equal((await records(chat.userId)).length, 1);
});

test("taking a message back removes its record only", async () => {
  const chat = await conversation();
  const kept = await send(chat, { recordActivity: true });
  const takenBack = await send(chat, { recordActivity: true });

  await messageRepository.deleteMessageRecord({
    teamId: chat.teamId,
    workspaceId: chat.workspaceId,
    threadId: chat.threadId,
    messageId: takenBack.id,
  });

  assert.deepEqual(
    (await records(chat.userId)).map((record) => record.messageId),
    [kept.id],
  );
});

test("a delete aimed at the wrong conversation leaves the record", async () => {
  const chat = await conversation();
  const message = await send(chat, { recordActivity: true });

  await messageRepository.deleteMessageRecord({
    teamId: chat.teamId,
    workspaceId: chat.workspaceId,
    threadId: randomUUID(),
    messageId: message.id,
  });

  assert.equal((await records(chat.userId)).length, 1);
});

test("account cleanup removes that user's records and no one else's", async () => {
  const leaving = await conversation();
  const staying = await conversation();
  await send(leaving, { recordActivity: true });
  await send(staying, { recordActivity: true });

  await store.deleteUserChatActivity(leaving.userId);

  assert.deepEqual(await records(leaving.userId), []);
  assert.equal((await records(staying.userId)).length, 1);
});

test("the backfill records missed messages once, from conversations a person started", async () => {
  const chat = await conversation();
  const scheduled = await conversation("scheduled");
  const missed = await send(chat);
  await send(chat, { role: "assistant" });
  await send(scheduled);

  assert.ok((await store.backfillChatActivity()) >= 1);
  assert.equal(await store.backfillChatActivity(), 0);

  assert.deepEqual(
    (await records(chat.userId)).map((record) => [
      record.messageId,
      record.sentAt.toISOString(),
    ]),
    [[missed.id, missed.createdAt]],
  );
  assert.deepEqual(await records(scheduled.userId), []);
});
