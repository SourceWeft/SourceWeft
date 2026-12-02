import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let bump: typeof import("./extract-after");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_bump");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  bump = await import("./extract-after");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

const OLD = new Date("2020-01-01T00:00:00Z");

const teamByWorkspace = new Map<string, string>();

async function addThread(input: {
  workspaceId: string;
  createdBy: string;
}): Promise<string> {
  let teamId = teamByWorkspace.get(input.workspaceId);
  if (!teamId) {
    teamId = randomUUID();
    teamByWorkspace.set(input.workspaceId, teamId);
    await schema.db.insert(schema.workspaces).values({
      id: input.workspaceId,
      organizationId: teamId,
      name: "Bump test",
      slug: input.workspaceId,
    });
  }
  const id = randomUUID();
  await schema.db.insert(schema.threads).values({
    id,
    teamId,
    workspaceId: input.workspaceId,
    title: "Bump test",
    createdBy: input.createdBy,
    memoryExtractAfter: OLD,
  });
  return id;
}

async function stamp(id: string): Promise<Date> {
  const [row] = await schema.db
    .select({ at: schema.threads.memoryExtractAfter })
    .from(schema.threads)
    .where(eq(schema.threads.id, id));
  return row!.at;
}

test("a new chat starts at its creation time by default", async () => {
  const ws = randomUUID();
  const id = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  await schema.db
    .update(schema.threads)
    .set({ memoryExtractAfter: sql`default` })
    .where(eq(schema.threads.id, id));
  expect((await stamp(id)).getTime()).toBeGreaterThan(OLD.getTime());
});

test("bumping by user moves only that person's chats", async () => {
  const user = randomUUID();
  const ws = randomUUID();
  const mine = await addThread({ workspaceId: ws, createdBy: user });
  const theirs = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  await bump.bumpMemoryExtractAfter({ userId: user });
  expect((await stamp(mine)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(theirs)).getTime()).toBe(OLD.getTime());
});

test("bumping by workspace moves every chat in it and no other", async () => {
  const ws = randomUUID();
  const a = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  const b = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  const other = await addThread({
    workspaceId: randomUUID(),
    createdBy: randomUUID(),
  });
  await bump.bumpMemoryExtractAfter({ workspaceId: ws });
  expect((await stamp(a)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(b)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(other)).getTime()).toBe(OLD.getTime());
});

test("bumping a user within a workspace leaves their other workspaces", async () => {
  const user = randomUUID();
  const ws = randomUUID();
  const inside = await addThread({ workspaceId: ws, createdBy: user });
  const outside = await addThread({
    workspaceId: randomUUID(),
    createdBy: user,
  });
  await bump.bumpMemoryExtractAfter({ userId: user, workspaceId: ws });
  expect((await stamp(inside)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(outside)).getTime()).toBe(OLD.getTime());
});

test("bumping by thread moves one chat", async () => {
  const user = randomUUID();
  const ws = randomUUID();
  const one = await addThread({ workspaceId: ws, createdBy: user });
  const two = await addThread({ workspaceId: ws, createdBy: user });
  await bump.bumpMemoryExtractAfter({ threadId: one });
  expect((await stamp(one)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(two)).getTime()).toBe(OLD.getTime());
});

async function addWorkspaceWithMemory(enabled: boolean) {
  const id = randomUUID();
  const organizationId = randomUUID();
  teamByWorkspace.set(id, organizationId);
  await schema.db.insert(schema.workspaces).values({
    id,
    organizationId,
    name: "Switch test",
    slug: id,
    memoryEnabled: enabled,
  });
  return id;
}

test("workspace switch off to on moves every chat in it", async () => {
  const store = await import("../workspace/store");
  const ws = await addWorkspaceWithMemory(false);
  const chat = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  await store.updateWorkspaceMemoryEnabledRecord({
    workspaceId: ws,
    enabled: true,
  });
  expect((await stamp(chat)).getTime()).toBeGreaterThan(OLD.getTime());
});

test("workspace switch on to on, or to off, does not move chats", async () => {
  const store = await import("../workspace/store");
  const ws = await addWorkspaceWithMemory(true);
  const chat = await addThread({ workspaceId: ws, createdBy: randomUUID() });
  await store.updateWorkspaceMemoryEnabledRecord({
    workspaceId: ws,
    enabled: true,
  });
  expect((await stamp(chat)).getTime()).toBe(OLD.getTime());
  await store.updateWorkspaceMemoryEnabledRecord({
    workspaceId: ws,
    enabled: false,
  });
  expect((await stamp(chat)).getTime()).toBe(OLD.getTime());
});

test("thread switch moves the chat only when it goes from off to on", async () => {
  const repository = await import("../threads/thread/repository");
  const user = randomUUID();
  const ws = randomUUID();
  const chat = await addThread({ workspaceId: ws, createdBy: user });
  const scope = {
    threadId: chat,
    teamId: teamByWorkspace.get(ws)!,
    workspaceId: ws,
    creatorUserId: user,
  };
  await repository.setThreadMemoryEnabledRecord({ ...scope, enabled: true });
  expect((await stamp(chat)).getTime()).toBe(OLD.getTime());
  await repository.setThreadMemoryEnabledRecord({ ...scope, enabled: false });
  expect((await stamp(chat)).getTime()).toBe(OLD.getTime());
  await repository.setThreadMemoryEnabledRecord({ ...scope, enabled: true });
  expect((await stamp(chat)).getTime()).toBeGreaterThan(OLD.getTime());
});

test("clearing a person's memories moves their chats in that workspace only", async () => {
  const service = await import("./service");
  const user = randomUUID();
  const ws = randomUUID();
  const inside = await addThread({ workspaceId: ws, createdBy: user });
  const other = await addThread({ workspaceId: randomUUID(), createdBy: user });
  await service.clearMemories({
    userId: user,
    teamId: teamByWorkspace.get(ws)!,
    workspaceId: ws,
  });
  expect((await stamp(inside)).getTime()).toBeGreaterThan(OLD.getTime());
  expect((await stamp(other)).getTime()).toBe(OLD.getTime());
});
