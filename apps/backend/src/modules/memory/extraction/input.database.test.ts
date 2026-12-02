import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let input: typeof import("./input");
const originalUrl = process.env.DATABASE_URL;

const OWNER = "owner-1";
const t = (seconds: number) => new Date(Date.UTC(2026, 5, 1, 0, 0, seconds));

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_input");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  input = await import("./input");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

beforeEach(async () => {
  await schema.db.delete(schema.messages);
  await schema.db.delete(schema.memoryExtractionCursors);
  await schema.db.delete(schema.threads);
  await schema.db.delete(schema.workspaces);
});

async function seedThread(extractAfter: Date) {
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Input",
    slug: workspaceId,
  });
  const threadId = randomUUID();
  await schema.db.insert(schema.threads).values({
    id: threadId,
    teamId,
    workspaceId,
    title: "Input",
    createdBy: OWNER,
    memoryExtractAfter: extractAfter,
  });
  return { threadId, teamId, workspaceId };
}

async function seedMessage(
  threadId: string,
  teamId: string,
  workspaceId: string,
  m: {
    role: "user" | "assistant";
    content: string;
    createdBy: string | null;
    mode?: "GLOBAL" | "BYOK";
    at: Date;
  },
) {
  await schema.db.insert(schema.messages).values({
    id: randomUUID(),
    teamId,
    workspaceId,
    threadId,
    role: m.role,
    content: m.content,
    createdBy: m.createdBy,
    metadata: m.mode ? { llmExecutionMode: m.mode } : {},
    createdAt: m.at,
  });
}

test("a message authored by someone other than the owner taints the batch", async () => {
  const { threadId, teamId, workspaceId } = await seedThread(t(0));
  await seedMessage(threadId, teamId, workspaceId, {
    role: "user",
    content: "my own note",
    createdBy: OWNER,
    mode: "GLOBAL",
    at: t(1),
  });
  await seedMessage(threadId, teamId, workspaceId, {
    role: "user",
    content: "colleague note while shared",
    createdBy: "colleague",
    mode: "GLOBAL",
    at: t(2),
  });

  const batch = await input.buildExtractionBatch(threadId);
  expect(batch).not.toBeNull();
  expect(batch!.foreignAuthor).toBe(true);
  // The foreign turn ran on the platform, so BYOK is not what tainted it.
  expect(batch!.byok).toBe(false);
});

test("the windowed loader keeps the nearest preceding user governing a reply", async () => {
  // Only the reply a1 is after the floor; its governing user (u1) sits before
  // the floor and must still be loaded so a BYOK turn taints its reply.
  const { threadId, teamId, workspaceId } = await seedThread(t(15));
  await seedMessage(threadId, teamId, workspaceId, {
    role: "user",
    content: "byok question",
    createdBy: OWNER,
    mode: "BYOK",
    at: t(10),
  });
  await seedMessage(threadId, teamId, workspaceId, {
    role: "assistant",
    content: "byok-generated answer",
    createdBy: null,
    at: t(20),
  });

  const batch = await input.buildExtractionBatch(threadId);
  expect(batch).not.toBeNull();
  expect(batch!.userMessages).toHaveLength(0);
  expect(batch!.byok).toBe(true);
});

test("the loader takes the nearest user before the floor, not an earlier one", async () => {
  // u0 (BYOK) then u1 (GLOBAL) both precede the floor; only the reply a1 is in
  // the window. The nearest preceding user is u1 (GLOBAL), so the reply is clean.
  const { threadId, teamId, workspaceId } = await seedThread(t(15));
  await seedMessage(threadId, teamId, workspaceId, {
    role: "user",
    content: "older byok turn",
    createdBy: OWNER,
    mode: "BYOK",
    at: t(5),
  });
  await seedMessage(threadId, teamId, workspaceId, {
    role: "user",
    content: "later global turn",
    createdBy: OWNER,
    mode: "GLOBAL",
    at: t(10),
  });
  await seedMessage(threadId, teamId, workspaceId, {
    role: "assistant",
    content: "the answer",
    createdBy: null,
    at: t(20),
  });

  const batch = await input.buildExtractionBatch(threadId);
  expect(batch).not.toBeNull();
  expect(batch!.byok).toBe(false);
  expect(batch!.foreignAuthor).toBe(false);
});
