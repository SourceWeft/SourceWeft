import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";
import type { MemoryActor } from "../repository";
import type { ApplyBatch } from "./apply";
import type { MemoryOperation } from "./model";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let apply: typeof import("./apply");
let cursor: typeof import("./cursor");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_apply");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  apply = await import("./apply");
  cursor = await import("./cursor");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

/** A fresh workspace, thread and actor; memory columns have no owner FK. */
async function freshScope() {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Apply test",
    slug: workspaceId,
  });
  const threadId = randomUUID();
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId,
    workspaceId,
    title: "Apply test",
    // An early floor so the in-transaction re-check (floor must not be past the
    // batch's last message) does not drop the test batches, which are in 2026-06.
    memoryExtractAfter: new Date(0),
  });
  const actor: MemoryActor = { userId: randomUUID(), teamId, workspaceId };
  return { actor, threadId };
}

function batch(
  threadId: string,
  overrides: Partial<ApplyBatch> = {},
): ApplyBatch {
  return {
    threadId,
    userMessages: [
      { id: "m1", text: "I really love hiking in the mountains every weekend" },
    ],
    last: { id: "m1", createdAt: new Date("2026-06-01T00:00:00.000Z") },
    cursorBefore: null,
    inputMemoryIds: new Set<string>(),
    ...overrides,
  };
}

function addOp(
  content: string,
  quote: string,
  messageId = "m1",
): MemoryOperation {
  return { op: "add", content, evidence: { messageId, quote } };
}

async function liveWorkspace(actor: MemoryActor) {
  return schema.db
    .select()
    .from(schema.userMemories)
    .where(
      and(
        eq(schema.userMemories.userId, actor.userId),
        eq(schema.userMemories.scope, "workspace"),
        isNull(schema.userMemories.deletedAt),
      ),
    );
}

test("a valid add is stored as a workspace, auto, non-byok memory", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result).toMatchObject({ added: 1, updated: 0, advanced: true });
  const rows = await liveWorkspace(actor);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.scope).toBe("workspace");
  expect(rows[0]!.origin).toBe("auto");
  expect(rows[0]!.locked).toBe(false);
  expect(rows[0]!.fromByok).toBe(false);
  expect(rows[0]!.sourceThreadId).toBe(threadId);
  expect(rows[0]!.sourceMessageId).toBe("m1");
});

test("a fabricated quote is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Enjoys skydiving", "goes skydiving often"),
  ]);
  expect(result.added).toBe(0);
  expect(result.dropped).toBe(1);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("a quote that only matches an assistant message is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const withAssistant = batch(threadId, {
    userMessages: [{ id: "m1", text: "what do you think?" }],
  });
  const result = await apply.applyMemoryOperations(actor, withAssistant, [
    // The quote is real text, but it belongs to an assistant turn (id a1),
    // which is not in userMessages.
    addOp("Likes concise answers", "concise answers", "a1"),
  ]);
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("a quote under four characters is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { userMessages: [{ id: "m1", text: "I love it" }] }),
    [addOp("Loves it", "I")],
  );
  expect(result.added).toBe(0);
});

test("content over the 500-character cap is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, {
      userMessages: [{ id: "m1", text: "I love hiking so very much indeed" }],
    }),
    [addOp("x".repeat(501), "love hiking")],
  );
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("content is trimmed and NUL characters are stripped before storing", async () => {
  const { actor, threadId } = await freshScope();
  await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("  Loves hiking\u0000 in the mountains  ", "love hiking"),
  ]);
  const rows = await liveWorkspace(actor);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.content).toBe("Loves hiking in the mountains");
  expect(rows[0]!.content.includes("\u0000")).toBe(false);
});

test("content that is blank after normalization is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("   \u0000  ", "love hiking"),
  ]);
  expect(result.added).toBe(0);
});

test("a credential in the content is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, {
      userMessages: [
        { id: "m1", text: "my key is sk-abcdefghijklmnopqrstuvwx" },
      ],
    }),
    [
      addOp(
        "API key is sk-abcdefghijklmnopqrstuvwx",
        "sk-abcdefghijklmnopqrstuvwx",
      ),
    ],
  );
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("an add duplicating a soft-deleted memory is not revived", async () => {
  const { actor, threadId } = await freshScope();
  await schema.db.insert(schema.userMemories).values({
    id: randomUUID(),
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Loves hiking in the mountains",
    origin: "auto",
    deletedAt: new Date(),
  });
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("an add that would exceed the workspace item limit is dropped", async () => {
  const { actor, threadId } = await freshScope();
  // Fill the workspace scope to its 50-item limit with short facts.
  for (let i = 0; i < 50; i++) {
    await schema.db.insert(schema.userMemories).values({
      id: randomUUID(),
      userId: actor.userId,
      scope: "workspace",
      teamId: actor.teamId,
      workspaceId: actor.workspaceId,
      content: `fact ${i}`,
      origin: "auto",
    });
  }
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(50);
});

test("a valid update replaces content and records the old version", async () => {
  const { actor, threadId } = await freshScope();
  const id = randomUUID();
  await schema.db.insert(schema.userMemories).values({
    id,
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Uses Postgres",
    origin: "auto",
  });
  const op: MemoryOperation = {
    op: "update",
    id,
    content: "Uses Postgres with Drizzle",
    evidence: { messageId: "m1", quote: "love hiking" },
  };
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { inputMemoryIds: new Set([id]) }),
    [op],
  );
  expect(result).toMatchObject({ updated: 1, advanced: true });
  const [row] = await schema.db
    .select()
    .from(schema.userMemories)
    .where(eq(schema.userMemories.id, id));
  expect(row!.content).toBe("Uses Postgres with Drizzle");
  const versions = await schema.db
    .select()
    .from(schema.userMemoryVersions)
    .where(eq(schema.userMemoryVersions.memoryId, id));
  expect(versions).toHaveLength(1);
  expect(versions[0]!.content).toBe("Uses Postgres");
});

test("an update of a locked memory is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const id = randomUUID();
  await schema.db.insert(schema.userMemories).values({
    id,
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Hand-written fact",
    origin: "manual",
    locked: true,
  });
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { inputMemoryIds: new Set([id]) }),
    [
      {
        op: "update",
        id,
        content: "Rewritten by extraction",
        evidence: { messageId: "m1", quote: "love hiking" },
      },
    ],
  );
  expect(result.updated).toBe(0);
  const [row] = await schema.db
    .select()
    .from(schema.userMemories)
    .where(eq(schema.userMemories.id, id));
  expect(row!.content).toBe("Hand-written fact");
});

test("an update that duplicates another live memory is dropped", async () => {
  const { actor, threadId } = await freshScope();
  for (const content of ["Uses Postgres", "Uses MySQL"]) {
    await schema.db.insert(schema.userMemories).values({
      id: randomUUID(),
      userId: actor.userId,
      scope: "workspace",
      teamId: actor.teamId,
      workspaceId: actor.workspaceId,
      content,
      origin: "auto",
    });
  }
  const [mysql] = await schema.db
    .select()
    .from(schema.userMemories)
    .where(eq(schema.userMemories.content, "Uses MySQL"));
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { inputMemoryIds: new Set([mysql!.id]) }),
    [
      {
        op: "update",
        id: mysql!.id,
        content: "Uses Postgres",
        evidence: { messageId: "m1", quote: "love hiking" },
      },
    ],
  );
  expect(result.updated).toBe(0);
});

test("an update to the text of a soft-deleted memory is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const liveId = randomUUID();
  await schema.db.insert(schema.userMemories).values({
    id: liveId,
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Uses MySQL",
    origin: "auto",
  });
  await schema.db.insert(schema.userMemories).values({
    id: randomUUID(),
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Removed fact worth not reviving",
    origin: "auto",
    deletedAt: new Date(),
  });
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { inputMemoryIds: new Set([liveId]) }),
    [
      {
        op: "update",
        id: liveId,
        content: "Removed fact worth not reviving",
        evidence: { messageId: "m1", quote: "love hiking" },
      },
    ],
  );
  expect(result.updated).toBe(0);
});

test("an update of an id not shown to the model is dropped", async () => {
  const { actor, threadId } = await freshScope();
  const id = randomUUID();
  await schema.db.insert(schema.userMemories).values({
    id,
    userId: actor.userId,
    scope: "workspace",
    teamId: actor.teamId,
    workspaceId: actor.workspaceId,
    content: "Uses Postgres",
    origin: "auto",
  });
  // inputMemoryIds is empty, so the target was not part of the model input.
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    {
      op: "update",
      id,
      content: "Changed",
      evidence: { messageId: "m1", quote: "love hiking" },
    },
  ]);
  expect(result.updated).toBe(0);
});

test("the cursor advances to the batch's last message", async () => {
  const { actor, threadId } = await freshScope();
  await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  const [cursor] = await schema.db
    .select()
    .from(schema.memoryExtractionCursors)
    .where(eq(schema.memoryExtractionCursors.threadId, threadId));
  expect(cursor!.processedMessageId).toBe("m1");
});

test("a concurrent cursor advance aborts the apply without writing", async () => {
  const { actor, threadId } = await freshScope();
  // First apply advances the cursor to m1.
  await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  const before = await liveWorkspace(actor);
  // A second apply built against the stale (null) cursor must detect that the
  // cursor already moved and abort.
  const result = await apply.applyMemoryOperations(
    actor,
    batch(threadId, { cursorBefore: null }),
    [addOp("A second fact from hiking", "love hiking")],
  );
  expect(result.advanced).toBe(false);
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(before.length);
});

test("the floor moving past the batch drops the writes in the transaction", async () => {
  const { actor, threadId } = await freshScope();
  // A share revoke (say) moved the floor to after the batch's last message.
  await schema.db
    .update(schema.threads)
    .set({ memoryExtractAfter: new Date("2026-07-01T00:00:00.000Z") })
    .where(eq(schema.threads.id, threadId));
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result.advanced).toBe(false);
  expect(result.added).toBe(0);
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("a thread switched off between build and apply drops the writes", async () => {
  const { actor, threadId } = await freshScope();
  await schema.db
    .update(schema.threads)
    .set({ memoryEnabled: false })
    .where(eq(schema.threads.id, threadId));
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result.advanced).toBe(false);
  expect(result.added).toBe(0);
});

test("auto-extract switched off between build and apply drops the writes", async () => {
  const { actor, threadId } = await freshScope();
  await schema.db.insert(schema.userSettings).values({
    userId: actor.userId,
    settings: { memory: { enabled: true, autoExtract: false } },
  });
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result.advanced).toBe(false);
  expect(result.added).toBe(0);
});

test("advanceCursor only ever moves forward, never backward", async () => {
  const { actor, threadId } = await freshScope();
  const userId = actor.userId;
  const later = new Date("2026-06-01T00:00:05.000Z");
  const earlier = new Date("2026-06-01T00:00:01.000Z");
  await cursor.advanceCursor(schema.db, {
    threadId,
    userId,
    last: { id: "m5", createdAt: later },
  });
  // A stale skip-advance for an older position must not move the cursor back.
  await cursor.advanceCursor(schema.db, {
    threadId,
    userId,
    last: { id: "m2", createdAt: earlier },
  });
  const [row] = await schema.db
    .select()
    .from(schema.memoryExtractionCursors)
    .where(eq(schema.memoryExtractionCursors.threadId, threadId));
  expect(row!.processedMessageId).toBe("m5");
  expect(row!.processedMessageCreatedAt.getTime()).toBe(later.getTime());
});

async function insertEverywhere(
  actor: MemoryActor,
  content: string,
  overrides: { deletedAt?: Date; fromByok?: boolean } = {},
) {
  await schema.db.insert(schema.userMemories).values({
    id: randomUUID(),
    userId: actor.userId,
    scope: "user",
    content,
    origin: "tool",
    ...overrides,
  });
}

test("an add repeating a memory that applies everywhere is dropped", async () => {
  const { actor, threadId } = await freshScope();
  // BYOK rows are never shown to the model, so only this check can catch them.
  await insertEverywhere(actor, "Loves hiking in the mountains", {
    fromByok: true,
  });
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("loves hiking in the mountains.", "love hiking"),
  ]);
  expect(result).toMatchObject({ added: 0, dropped: 1, advanced: true });
  expect(await liveWorkspace(actor)).toHaveLength(0);
});

test("a removed everywhere memory is not re-added to the workspace", async () => {
  const { actor, threadId } = await freshScope();
  await insertEverywhere(actor, "Loves hiking in the mountains", {
    deletedAt: new Date(),
  });
  const result = await apply.applyMemoryOperations(actor, batch(threadId), [
    addOp("Loves hiking in the mountains", "love hiking"),
  ]);
  expect(result).toMatchObject({ added: 0, dropped: 1, advanced: true });
});
