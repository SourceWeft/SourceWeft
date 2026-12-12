import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";
import type { MemoryActor } from "../service";
import type { TidyPlan } from "./operations";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let service: typeof import("../service");
let apply: typeof import("./apply");
let state: typeof import("./state");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("mem_tidy_apply");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  service = await import("../service");
  apply = await import("./apply");
  state = await import("./state");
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

async function add(actor: MemoryActor, content: string) {
  const result = await service.saveMemory(actor, {
    content,
    scope: "workspace",
    origin: "tool",
  });
  if (!result.ok) throw new Error(`expected add, got ${result.code}`);
  return result.memory.id;
}

async function rowOf(id: string) {
  const [row] = await schema.db
    .select()
    .from(schema.userMemories)
    .where(eq(schema.userMemories.id, id));
  return row!;
}

async function snapshot(ids: string[]) {
  const map = new Map<string, Date>();
  for (const id of ids) map.set(id, (await rowOf(id)).updatedAt);
  return map;
}

test("a merge rewrites the survivor, soft-deletes the duplicate, and records a version", async () => {
  const actor = freshActor();
  const keep = await add(actor, "Prefers TypeScript");
  const dup = await add(actor, "likes typescript");
  const snap = await snapshot([keep, dup]);
  const plan: TidyPlan = {
    updates: [
      { id: keep, scope: "workspace", content: "Prefers TypeScript and Go" },
    ],
    removes: [{ id: dup, scope: "workspace", keptId: keep }],
    dropped: 0,
  };

  const result = await apply.applyTidyPlan(actor, plan, snap);
  expect(result).toEqual({ updated: 1, removed: 1, skipped: 0 });

  expect((await rowOf(keep)).content).toBe("Prefers TypeScript and Go");
  expect((await rowOf(dup)).deletedAt).not.toBeNull();
  const versions = await schema.db
    .select()
    .from(schema.userMemoryVersions)
    .where(eq(schema.userMemoryVersions.memoryId, keep));
  expect(versions).toHaveLength(1);
  // The watermark was written in the same transaction.
  expect(await state.readTidyState(schema.db, actor)).not.toBeNull();
});

test("a survivor whose rewrite is skipped keeps its duplicate", async () => {
  const actor = freshActor();
  const keep = await add(actor, "Prefers tabs");
  const dup = await add(actor, "likes tabs");
  const snap = await snapshot([keep, dup]);

  // A concurrent edit moves the survivor on after the snapshot was taken, so
  // its planned rewrite is skipped. Bump updatedAt to a clearly later instant
  // so the guard cannot tie on the ms.
  const later = new Date(snap.get(keep)!.getTime() + 60_000);
  await schema.db
    .update(schema.userMemories)
    .set({ content: "Prefers tabs, two wide", updatedAt: later })
    .where(eq(schema.userMemories.id, keep));

  const plan: TidyPlan = {
    updates: [{ id: keep, scope: "workspace", content: "Prefers hard tabs" }],
    removes: [{ id: dup, scope: "workspace", keptId: keep }],
    dropped: 0,
  };
  const result = await apply.applyTidyPlan(actor, plan, snap);
  // The rewrite is skipped (changed), so the removal of the duplicate is
  // skipped too — the rewrite may have been what carried the duplicate's info.
  expect(result.updated).toBe(0);
  expect(result.removed).toBe(0);
  expect(result.skipped).toBe(2);
  expect((await rowOf(keep)).content).toBe("Prefers tabs, two wide");
  expect((await rowOf(dup)).deletedAt).toBeNull();
});

test("a removal whose survivor changed since the snapshot is skipped", async () => {
  const actor = freshActor();
  const keep = await add(actor, "Based in Berlin");
  const dup = await add(actor, "lives in berlin");
  const snap = await snapshot([keep, dup]);

  // The survivor is concurrently edited; there is no planned rewrite for it, so
  // the removal must still verify the survivor is unchanged and skip otherwise.
  const later = new Date(snap.get(keep)!.getTime() + 60_000);
  await schema.db
    .update(schema.userMemories)
    .set({ content: "Based in Berlin, Germany", updatedAt: later })
    .where(eq(schema.userMemories.id, keep));

  const plan: TidyPlan = {
    updates: [],
    removes: [{ id: dup, scope: "workspace", keptId: keep }],
    dropped: 0,
  };
  const result = await apply.applyTidyPlan(actor, plan, snap);
  expect(result).toEqual({ updated: 0, removed: 0, skipped: 1 });
  expect((await rowOf(dup)).deletedAt).toBeNull();
});

test("a removal whose survivor is already gone is skipped", async () => {
  const actor = freshActor();
  const keep = await add(actor, "Based in Berlin");
  const dup = await add(actor, "lives in berlin");
  const snap = await snapshot([keep, dup]);
  await service.forgetMemory(actor, keep); // survivor gone before apply

  const plan: TidyPlan = {
    updates: [],
    removes: [{ id: dup, scope: "workspace", keptId: keep }],
    dropped: 0,
  };
  const result = await apply.applyTidyPlan(actor, plan, snap);
  expect(result).toEqual({ updated: 0, removed: 0, skipped: 1 });
  expect((await rowOf(dup)).deletedAt).toBeNull();
});

test("a locked target is never modified", async () => {
  const actor = freshActor();
  const id = await add(actor, "Ships on Fridays");
  await schema.db
    .update(schema.userMemories)
    .set({ locked: true })
    .where(eq(schema.userMemories.id, id));
  const snap = await snapshot([id]);

  const plan: TidyPlan = {
    updates: [
      { id, scope: "workspace", content: "Ships on Fridays, before noon" },
    ],
    removes: [],
    dropped: 0,
  };
  const result = await apply.applyTidyPlan(actor, plan, snap);
  expect(result.updated).toBe(0);
  expect(result.skipped).toBe(1);
  expect((await rowOf(id)).content).toBe("Ships on Fridays");
});
