import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";
import type { MemoryActor } from "./service";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let service: typeof import("./service");
let cleanup: typeof import("./cleanup");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_cleanup");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  service = await import("./service");
  cleanup = await import("./cleanup");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

function freshActor(): MemoryActor {
  return {
    userId: randomUUID(),
    teamId: randomUUID(),
    workspaceId: randomUUID(),
  };
}

async function add(
  actor: MemoryActor,
  scope: "user" | "workspace",
  content: string,
  threadId?: string,
) {
  const result = await service.saveMemory(actor, {
    content,
    scope,
    origin: "tool",
    sourceThreadId: threadId,
  });
  if (!result.ok) throw new Error(`expected add, got ${result.code}`);
  return result.memory.id;
}

/** Replace a memory's content once, so it has one stored version. */
async function revise(actor: MemoryActor, id: string, content: string) {
  const result = await service.saveMemory(actor, {
    id,
    content,
    scope: "user",
    origin: "tool",
  });
  if (!result.ok) throw new Error(`expected update, got ${result.code}`);
}

async function survivors(ids: string[]) {
  const rows = await schema.db
    .select({ id: schema.userMemories.id })
    .from(schema.userMemories)
    .where(inArray(schema.userMemories.id, ids));
  return rows.map((row) => row.id).sort();
}

async function versionCount(memoryId: string) {
  const rows = await schema.db
    .select({ id: schema.userMemoryVersions.id })
    .from(schema.userMemoryVersions)
    .where(eq(schema.userMemoryVersions.memoryId, memoryId));
  return rows.length;
}

test("deleting a user's memories removes both scopes everywhere and their versions", async () => {
  const actor = freshActor();
  const elsewhere = { ...freshActor(), userId: actor.userId };
  const colleague = { ...actor, userId: randomUUID() };

  const userScope = await add(actor, "user", "prefers short answers");
  await revise(actor, userScope, "prefers long answers");
  const here = await add(actor, "workspace", "project uses metric units");
  const there = await add(elsewhere, "workspace", "project uses imperial");
  const theirs = await add(colleague, "user", "writes in French");
  expect(await versionCount(userScope)).toBe(1);

  expect(await cleanup.deleteUserMemories(actor.userId)).toBe(3);

  expect(await survivors([userScope, here, there, theirs])).toEqual([theirs]);
  expect(await versionCount(userScope)).toBe(0);
});

test("deleting a team's memories removes every member's workspace rows only", async () => {
  const actor = freshActor();
  const colleague = { ...actor, userId: randomUUID() };
  const sibling = { ...actor, workspaceId: randomUUID() };
  const otherTeam = { ...freshActor(), userId: actor.userId };

  const mine = await add(actor, "workspace", "ships on Fridays");
  const theirs = await add(colleague, "workspace", "reviews on Mondays");
  const siblingRow = await add(sibling, "workspace", "uses tabs");
  const userScope = await add(actor, "user", "prefers short answers");
  const outside = await add(otherTeam, "workspace", "uses spaces");

  expect(await cleanup.deleteTeamMemories(actor.teamId)).toBe(3);

  expect(
    await survivors([mine, theirs, siblingRow, userScope, outside]),
  ).toEqual([userScope, outside].sort());
});

test("deleting a member's memories removes their workspace rows in that team", async () => {
  const actor = freshActor();
  const sibling = { ...actor, workspaceId: randomUUID() };
  const colleague = { ...actor, userId: randomUUID() };
  const otherTeam = { ...freshActor(), userId: actor.userId };

  const mine = await add(actor, "workspace", "ships on Fridays");
  const siblingRow = await add(sibling, "workspace", "uses tabs");
  const userScope = await add(actor, "user", "prefers short answers");
  const theirs = await add(colleague, "workspace", "reviews on Mondays");
  const outside = await add(otherTeam, "workspace", "uses spaces");

  expect(
    await cleanup.deleteMemberMemories({
      userId: actor.userId,
      teamId: actor.teamId,
    }),
  ).toBe(2);

  expect(
    await survivors([mine, siblingRow, userScope, theirs, outside]),
  ).toEqual([userScope, theirs, outside].sort());
});

test("naming a workspace limits the member deletion to it", async () => {
  const actor = freshActor();
  const sibling = { ...actor, workspaceId: randomUUID() };

  const mine = await add(actor, "workspace", "ships on Fridays");
  const siblingRow = await add(sibling, "workspace", "uses tabs");
  const userScope = await add(actor, "user", "prefers short answers");

  expect(
    await cleanup.deleteMemberMemories({
      userId: actor.userId,
      teamId: actor.teamId,
      workspaceId: actor.workspaceId,
    }),
  ).toBe(1);

  expect(await survivors([mine, siblingRow, userScope])).toEqual(
    [siblingRow, userScope].sort(),
  );
});

test("an empty workspace id deletes nothing rather than the whole team", async () => {
  const actor = freshActor();
  const mine = await add(actor, "workspace", "ships on Fridays");

  expect(
    await cleanup.deleteMemberMemories({
      userId: actor.userId,
      teamId: actor.teamId,
      workspaceId: "",
    }),
  ).toBe(0);

  expect(await survivors([mine])).toEqual([mine]);
});

test("deleting the source thread keeps the memory and drops the link", async () => {
  const actor = freshActor();
  const threadId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: actor.workspaceId,
    organizationId: actor.teamId,
    name: "Memory cleanup test",
    slug: `memory-cleanup-${actor.workspaceId}`,
  });
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    title: "Memory cleanup test",
  });
  const id = await add(actor, "workspace", "ships on Fridays", threadId);

  const sourceOf = async () => {
    const [row] = await schema.db
      .select({ sourceThreadId: schema.userMemories.sourceThreadId })
      .from(schema.userMemories)
      .where(eq(schema.userMemories.id, id));
    return row;
  };
  expect(await sourceOf()).toEqual({ sourceThreadId: threadId });

  await schema.db.delete(schema.threads).where(eq(schema.threads.id, threadId));

  expect(await sourceOf()).toEqual({ sourceThreadId: null });
});

async function chatFor(actor: MemoryActor, createdBy = actor.userId) {
  const [workspace] = await schema.db
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, actor.workspaceId));
  if (!workspace) {
    await schema.db.insert(schema.workspaces).values({
      id: actor.workspaceId,
      organizationId: actor.teamId,
      name: "Extraction cleanup test",
      slug: `extraction-cleanup-${actor.workspaceId}`,
    });
  }
  const threadId = randomUUID();
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    title: "Extraction cleanup test",
    createdBy,
  });
  await schema.db.insert(schema.memoryExtractionCursors).values({
    threadId,
    userId: createdBy,
    processedMessageId: randomUUID(),
    processedMessageCreatedAt: new Date(),
  });
  await schema.db.insert(schema.memoryExtractionCalls).values({
    id: randomUUID(),
    userId: createdBy,
    threadId,
  });
  return threadId;
}

async function extractionRows(threadIds: string[]) {
  const cursors = await schema.db
    .select({ id: schema.memoryExtractionCursors.threadId })
    .from(schema.memoryExtractionCursors)
    .where(inArray(schema.memoryExtractionCursors.threadId, threadIds));
  const calls = await schema.db
    .select({ id: schema.memoryExtractionCalls.threadId })
    .from(schema.memoryExtractionCalls)
    .where(inArray(schema.memoryExtractionCalls.threadId, threadIds));
  return {
    cursors: cursors.map((row) => row.id).sort(),
    calls: calls.map((row) => row.id).sort(),
  };
}

test("deleting a user's memories also removes their cursors and call records", async () => {
  const actor = freshActor();
  const colleague = { ...actor, userId: randomUUID() };
  const mine = await chatFor(actor);
  const theirs = await chatFor(colleague);

  await cleanup.deleteUserMemories(actor.userId);

  expect(await extractionRows([mine, theirs])).toEqual({
    cursors: [theirs],
    calls: [theirs],
  });
});

test("deleting a team's memories removes its cursors but keeps the call records", async () => {
  const actor = freshActor();
  const inside = await chatFor(actor);
  const outside = await chatFor({ ...freshActor(), userId: actor.userId });

  await cleanup.deleteTeamMemories(actor.teamId);

  // Cursors go; the daily-cap call records stay (the account is not deleted).
  expect(await extractionRows([inside, outside])).toEqual({
    cursors: [outside],
    calls: [inside, outside].sort(),
  });
});

test("deleting a member's memories removes only their cursors, keeping call records", async () => {
  const actor = freshActor();
  const sibling = { ...actor, workspaceId: randomUUID() };
  const colleague = { ...actor, userId: randomUUID() };
  const mine = await chatFor(actor);
  const siblingChat = await chatFor(sibling);
  const theirs = await chatFor(colleague);

  await cleanup.deleteMemberMemories({
    userId: actor.userId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
  });
  expect(await extractionRows([mine, siblingChat, theirs])).toEqual({
    cursors: [siblingChat, theirs].sort(),
    calls: [mine, siblingChat, theirs].sort(),
  });

  await cleanup.deleteMemberMemories({
    userId: actor.userId,
    teamId: actor.teamId,
  });
  expect(await extractionRows([siblingChat, theirs])).toEqual({
    cursors: [theirs],
    calls: [siblingChat, theirs].sort(),
  });
});

test("deleting a member's memories moves the extraction floor for their chats", async () => {
  const actor = freshActor();
  const old = new Date("2020-01-01T00:00:00Z");
  const chat = await chatFor(actor);
  await schema.db
    .update(schema.threads)
    .set({ memoryExtractAfter: old })
    .where(eq(schema.threads.id, chat));

  await cleanup.deleteMemberMemories({
    userId: actor.userId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
  });

  const [row] = await schema.db
    .select({ at: schema.threads.memoryExtractAfter })
    .from(schema.threads)
    .where(eq(schema.threads.id, chat));
  expect(row!.at.getTime()).toBeGreaterThan(old.getTime());
});

async function seedTidyRun(actor: MemoryActor) {
  await schema.db.insert(schema.memoryTidyRuns).values({
    userId: actor.userId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    lastTidiedAt: new Date(),
  });
}

async function tidyRunUsers(users: string[]) {
  const rows = await schema.db
    .select({ userId: schema.memoryTidyRuns.userId })
    .from(schema.memoryTidyRuns)
    .where(inArray(schema.memoryTidyRuns.userId, users));
  return rows.map((row) => row.userId).sort();
}

test("deleting a user's memories removes all of their tidy-run rows", async () => {
  const actor = freshActor();
  const elsewhere = { ...freshActor(), userId: actor.userId };
  const colleague = { ...actor, userId: randomUUID() };
  await seedTidyRun(actor);
  await seedTidyRun(elsewhere);
  await seedTidyRun(colleague);

  await cleanup.deleteUserMemories(actor.userId);

  expect(await tidyRunUsers([actor.userId, colleague.userId])).toEqual([
    colleague.userId,
  ]);
});

test("deleting a team's memories removes that team's tidy-run rows only", async () => {
  const actor = freshActor();
  const colleague = { ...actor, userId: randomUUID() };
  const otherTeam = { ...freshActor(), userId: actor.userId };
  await seedTidyRun(actor);
  await seedTidyRun(colleague);
  await seedTidyRun(otherTeam);

  await cleanup.deleteTeamMemories(actor.teamId);

  const remaining = await schema.db
    .select({ teamId: schema.memoryTidyRuns.teamId })
    .from(schema.memoryTidyRuns)
    .where(
      inArray(schema.memoryTidyRuns.teamId, [actor.teamId, otherTeam.teamId]),
    );
  expect(remaining.map((row) => row.teamId)).toEqual([otherTeam.teamId]);
});

test("deleting a member's memories removes their tidy-run rows, by workspace when named", async () => {
  const actor = freshActor();
  const sibling = { ...actor, workspaceId: randomUUID() };
  const colleague = { ...actor, userId: randomUUID() };
  await seedTidyRun(actor);
  await seedTidyRun(sibling);
  await seedTidyRun(colleague);

  await cleanup.deleteMemberMemories({
    userId: actor.userId,
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
  });
  // Only the named workspace's unit went; the sibling workspace and colleague stay.
  let rows = await schema.db
    .select({
      userId: schema.memoryTidyRuns.userId,
      workspaceId: schema.memoryTidyRuns.workspaceId,
    })
    .from(schema.memoryTidyRuns)
    .where(
      inArray(schema.memoryTidyRuns.userId, [actor.userId, colleague.userId]),
    );
  // The colleague shares the named workspace, so compare member by member.
  expect(rows.map((row) => `${row.userId}:${row.workspaceId}`).sort()).toEqual(
    [
      `${actor.userId}:${sibling.workspaceId}`,
      `${colleague.userId}:${colleague.workspaceId}`,
    ].sort(),
  );

  // Without a workspace, the member's remaining units in the team go too.
  await cleanup.deleteMemberMemories({
    userId: actor.userId,
    teamId: actor.teamId,
  });
  rows = await schema.db
    .select({
      userId: schema.memoryTidyRuns.userId,
      workspaceId: schema.memoryTidyRuns.workspaceId,
    })
    .from(schema.memoryTidyRuns)
    .where(
      inArray(schema.memoryTidyRuns.userId, [actor.userId, colleague.userId]),
    );
  expect(rows.map((row) => row.userId)).toEqual([colleague.userId]);
});

test("deleting a chat removes its cursor and keeps the call record without the link", async () => {
  const actor = freshActor();
  const chat = await chatFor(actor);

  await schema.db.delete(schema.threads).where(eq(schema.threads.id, chat));

  expect(await extractionRows([chat])).toEqual({ cursors: [], calls: [] });
  const calls = await schema.db
    .select()
    .from(schema.memoryExtractionCalls)
    .where(eq(schema.memoryExtractionCalls.userId, actor.userId));
  expect(calls).toHaveLength(1);
  expect(calls[0]!.threadId).toBeNull();
});
