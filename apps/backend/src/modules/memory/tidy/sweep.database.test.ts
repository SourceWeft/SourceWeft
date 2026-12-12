import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";
import type { MemoryActor } from "../service";
import { TIDY_MIN_INTERVAL_MS } from "./trigger";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let service: typeof import("../service");
let sweep: typeof import("./sweep");
let state: typeof import("./state");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_tidy_sweep");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  service = await import("../service");
  sweep = await import("./sweep");
  state = await import("./state");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

const NOW = new Date("2026-06-10T00:00:00Z");

async function workspaceActor(memoryEnabled = true): Promise<MemoryActor> {
  const actor: MemoryActor = {
    userId: randomUUID(),
    teamId: randomUUID(),
    workspaceId: randomUUID(),
  };
  await schema.db.insert(schema.workspaces).values({
    id: actor.workspaceId,
    organizationId: actor.teamId,
    name: "Tidy sweep test",
    slug: `tidy-sweep-${actor.workspaceId}`,
    memoryEnabled,
  });
  return actor;
}

async function addWorkspaceMemory(
  actor: MemoryActor,
  content: string,
  extra: { fromByok?: boolean; locked?: boolean } = {},
) {
  const result = await service.saveMemory(actor, {
    content,
    scope: "workspace",
    origin: "tool",
    fromByok: extra.fromByok,
  });
  if (!result.ok) throw new Error(`expected add, got ${result.code}`);
  if (extra.locked) {
    await schema.db
      .update(schema.userMemories)
      .set({ locked: true })
      .where(eq(schema.userMemories.id, result.memory.id));
  }
  return result.memory.id;
}

async function isDue(actor: MemoryActor): Promise<boolean> {
  const due = await sweep.selectDueTidyUnits(NOW);
  return due.some(
    (unit) =>
      unit.userId === actor.userId && unit.workspaceId === actor.workspaceId,
  );
}

test("a workspace with a tidyable memory and memory on is due", async () => {
  const actor = await workspaceActor();
  await addWorkspaceMemory(actor, "likes tea");
  expect(await isDue(actor)).toBe(true);
});

test("a workspace with memory off is never due", async () => {
  const actor = await workspaceActor(false);
  await addWorkspaceMemory(actor, "likes tea");
  expect(await isDue(actor)).toBe(false);
});

test("only BYOK or locked memories make a workspace not due", async () => {
  const actor = await workspaceActor();
  await addWorkspaceMemory(actor, "from a byok chat", { fromByok: true });
  await addWorkspaceMemory(actor, "hand written", { locked: true });
  expect(await isDue(actor)).toBe(false);
});

test("a unit still backing off is not due, and one tidied over a day ago is", async () => {
  const actor = await workspaceActor();
  await addWorkspaceMemory(actor, "likes tea");

  await state.deferTidy(schema.db, actor, new Date(NOW.getTime() + 60_000));
  expect(await isDue(actor)).toBe(false);

  // Backoff cleared, last tidied just over a day ago.
  await state.recordTidied(
    schema.db,
    actor,
    new Date(NOW.getTime() - TIDY_MIN_INTERVAL_MS - 1000),
  );
  expect(await isDue(actor)).toBe(true);

  // Tidied within the last day: not due again yet.
  await state.recordTidied(schema.db, actor, new Date(NOW.getTime() - 60_000));
  expect(await isDue(actor)).toBe(false);
});

test("purgeSoftDeletedMemories deletes rows soft-deleted over 30 days ago", async () => {
  const actor = await workspaceActor();
  const id = await addWorkspaceMemory(actor, "to be purged");
  const old = new Date(NOW.getTime() - 40 * 24 * 60 * 60 * 1000);
  await schema.db
    .update(schema.userMemories)
    .set({ deletedAt: old })
    .where(eq(schema.userMemories.id, id));

  const removed = await sweep.purgeSoftDeletedMemories(NOW);
  expect(removed).toBeGreaterThanOrEqual(1);
  const [row] = await schema.db
    .select({ id: schema.userMemories.id })
    .from(schema.userMemories)
    .where(eq(schema.userMemories.id, id));
  expect(row).toBeUndefined();
});
