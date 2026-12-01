import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";
import type { MemoryActor } from "./service";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let service: typeof import("./service");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_service");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  const connection = await schema.database.query(
    "select to_regclass('public.user_memories') as memories, to_regclass('public.user_memory_versions') as versions",
  );
  expect(connection.rows[0].memories).toBe("user_memories");
  expect(connection.rows[0].versions).toBe("user_memory_versions");
  service = await import("./service");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

/**
 * `user_memories` has no foreign key on the owner, team or workspace columns
 * (only the optional source thread references another table), so a fresh actor
 * is just three unused ids. Each test gets its own so their memories never mix.
 */
function freshActor(): MemoryActor {
  return {
    userId: randomUUID(),
    teamId: randomUUID(),
    workspaceId: randomUUID(),
  };
}

/** Read the stored BYOK flag directly: the contract's Memory does not expose it. */
async function byokFlag(id: string): Promise<boolean> {
  const [row] = await schema.db
    .select({ fromByok: schema.userMemories.fromByok })
    .from(schema.userMemories)
    .where(eq(schema.userMemories.id, id))
    .limit(1);
  return row!.fromByok;
}

async function addUser(actor: MemoryActor, content: string) {
  const result = await service.saveMemory(actor, {
    content,
    scope: "user",
    origin: "tool",
  });
  if (!result.ok) throw new Error(`expected add, got ${result.code}`);
  return result;
}

test("the twenty-first user memory is refused for the item limit", async () => {
  const actor = freshActor();
  for (let i = 0; i < 20; i++) {
    const result = await addUser(actor, `fact number ${i}`);
    expect(result.action).toBe("added");
  }
  expect(
    await service.saveMemory(actor, {
      content: "one too many",
      scope: "user",
      origin: "tool",
    }),
  ).toEqual({ ok: false, code: "LIMIT" });
  const list = await service.listMemories(actor);
  expect(list.user).toHaveLength(20);
});

test("a save that pushes the user total past 1500 characters is refused", async () => {
  const actor = freshActor();
  // Three distinct 500-character memories sit exactly on the 1500 total.
  for (const suffix of ["b", "c", "d"]) {
    const result = await addUser(actor, "a".repeat(499) + suffix);
    expect(result.action).toBe("added");
  }
  expect(
    await service.saveMemory(actor, {
      content: "z",
      scope: "user",
      origin: "tool",
    }),
  ).toEqual({ ok: false, code: "LIMIT" });
});

test("two concurrent saves with one slot left let exactly one through", async () => {
  const actor = freshActor();
  for (let i = 0; i < 19; i++) await addUser(actor, `slot ${i}`);
  const [a, b] = await Promise.all([
    service.saveMemory(actor, {
      content: "racer A",
      scope: "user",
      origin: "tool",
    }),
    service.saveMemory(actor, {
      content: "racer B",
      scope: "user",
      origin: "tool",
    }),
  ]);
  const outcomes = [a, b];
  expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
  expect(outcomes.filter((r) => !r.ok && r.code === "LIMIT")).toHaveLength(1);
  const list = await service.listMemories(actor);
  expect(list.user).toHaveLength(20);
});

test("re-saving normalized-identical content returns unchanged, not a duplicate", async () => {
  const actor = freshActor();
  const first = await addUser(actor, "Likes tea");
  const again = await service.saveMemory(actor, {
    content: "  likes   TEA.  ",
    scope: "user",
    origin: "tool",
  });
  expect(again.ok).toBe(true);
  if (!again.ok) throw new Error("unreachable");
  expect(again.action).toBe("unchanged");
  expect(again.memory.id).toBe(first.memory.id);
  const list = await service.listMemories(actor);
  expect(list.user).toHaveLength(1);
});

test("content that is too long or holds a secret is refused before any write", async () => {
  const actor = freshActor();
  expect(
    await service.saveMemory(actor, {
      content: "x".repeat(501),
      scope: "user",
      origin: "tool",
    }),
  ).toEqual({ ok: false, code: "TOO_LONG" });
  expect(
    await service.saveMemory(actor, {
      content: "my key is sk-proj-abcdef0123456789ABCDEFGH",
      scope: "user",
      origin: "tool",
    }),
  ).toEqual({ ok: false, code: "SENSITIVE" });
  expect((await service.listMemories(actor)).user).toHaveLength(0);
});

test("empty, blank, or punctuation-only content is refused before any write", async () => {
  const actor = freshActor();
  for (const content of ["", "   ", "...", "   !!??  ", "　"]) {
    expect(
      await service.saveMemory(actor, {
        content,
        scope: "user",
        origin: "tool",
      }),
    ).toEqual({ ok: false, code: "EMPTY" });
  }
  expect((await service.listMemories(actor)).user).toHaveLength(0);
});

test("a 500 code-point memory is stored even when it is astral", async () => {
  const actor = freshActor();
  // 500 emoji = 1000 UTF-16 units; the cap is on code points, so it fits.
  const result = await service.saveMemory(actor, {
    content: "\u{1F600}".repeat(500),
    scope: "user",
    origin: "tool",
  });
  expect(result.ok).toBe(true);
  expect(
    await service.saveMemory(actor, {
      content: "\u{1F600}".repeat(501),
      scope: "user",
      origin: "tool",
    }),
  ).toEqual({ ok: false, code: "TOO_LONG" });
});

test("another person and another workspace cannot read, edit or delete a memory", async () => {
  const owner = freshActor();
  const saved = await service.saveMemory(owner, {
    content: "workspace-only note",
    scope: "workspace",
    origin: "tool",
  });
  if (!saved.ok) throw new Error("expected add");
  const id = saved.memory.id;

  const stranger = freshActor();
  const otherWorkspace: MemoryActor = { ...owner, workspaceId: randomUUID() };

  for (const outsider of [stranger, otherWorkspace]) {
    const list = await service.listMemories(outsider);
    expect(list.workspace).toHaveLength(0);
    expect(
      await service.saveMemory(outsider, {
        content: "hijack",
        scope: "workspace",
        id,
        origin: "tool",
      }),
    ).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await service.forgetMemory(outsider, id)).toBe(false);
    const missing = { ok: false, code: "NOT_FOUND" };
    expect(await service.restoreMemory(outsider, id)).toEqual(missing);
    expect(await service.revertMemory(outsider, id)).toEqual(missing);
  }
  // The owner still has it in its own workspace.
  expect((await service.listMemories(owner)).workspace).toHaveLength(1);
});

test("a user memory follows the person across workspaces", async () => {
  const owner = freshActor();
  await service.saveMemory(owner, {
    content: "prefers metric units",
    scope: "user",
    origin: "manual",
  });
  const sameUserElsewhere: MemoryActor = {
    ...owner,
    workspaceId: randomUUID(),
  };
  expect((await service.listMemories(sameUserElsewhere)).user).toHaveLength(1);
});

test("automatic extraction cannot change a locked memory, but a tool can", async () => {
  const actor = freshActor();
  const manual = await service.saveMemory(actor, {
    content: "call me Alex",
    scope: "user",
    origin: "manual",
  });
  if (!manual.ok) throw new Error("expected add");
  expect(manual.memory.locked).toBe(true);

  expect(
    await service.saveMemory(actor, {
      content: "call me Sam",
      scope: "user",
      id: manual.memory.id,
      origin: "auto",
    }),
  ).toEqual({ ok: false, code: "LOCKED" });

  const toolEdit = await service.saveMemory(actor, {
    content: "call me Sam",
    scope: "user",
    id: manual.memory.id,
    origin: "tool",
  });
  expect(toolEdit.ok).toBe(true);
  if (!toolEdit.ok) throw new Error("unreachable");
  expect(toolEdit.action).toBe("updated");
  // A tool edit leaves the lock in place.
  expect(toolEdit.memory.locked).toBe(true);
  expect(toolEdit.memory.content).toBe("call me Sam");
});

test("an update records a version and revert restores the previous content", async () => {
  const actor = freshActor();
  const first = await addUser(actor, "status: drafting");
  const updated = await service.saveMemory(actor, {
    content: "status: shipped",
    scope: "user",
    id: first.memory.id,
    origin: "tool",
  });
  expect(updated.ok).toBe(true);
  if (!updated.ok) throw new Error("unreachable");
  expect(updated.action).toBe("updated");

  expect(await service.revertMemory(actor, first.memory.id)).toEqual({
    ok: true,
  });
  const list = await service.listMemories(actor);
  expect(list.user).toHaveLength(1);
  expect(list.user[0]!.content).toBe("status: drafting");

  // There is nothing to revert to for a memory that was never edited.
  const pristineActor = freshActor();
  const pristine = await addUser(pristineActor, "untouched");
  expect(await service.revertMemory(pristineActor, pristine.memory.id)).toEqual(
    { ok: false, code: "NOT_FOUND" },
  );
});

test("an updated save reports its version id and the scope it came from", async () => {
  const actor = freshActor();
  const first = await addUser(actor, "v1");
  const id = first.memory.id;

  // A content change writes a version and reports its id.
  const edited = await service.saveMemory(actor, {
    content: "v2",
    scope: "user",
    id,
    origin: "tool",
  });
  if (!edited.ok || edited.action !== "updated") {
    throw new Error("expected a content update");
  }
  expect(typeof edited.versionId).toBe("string");
  expect(edited.previousScope).toBe("user");

  // A scope-only move writes no version but still reports the former scope.
  const moved = await service.saveMemory(actor, {
    content: "v2",
    scope: "workspace",
    id,
    origin: "tool",
  });
  if (!moved.ok || moved.action !== "updated") {
    throw new Error("expected a scope move");
  }
  expect(moved.versionId).toBeNull();
  expect(moved.previousScope).toBe("user");
  expect(moved.memory.scope).toBe("workspace");
});

test("a guarded revert unwinds its own edit but refuses a superseded version", async () => {
  const actor = freshActor();
  const first = await addUser(actor, "v1");
  const id = first.memory.id;

  const edit1 = await service.saveMemory(actor, {
    content: "v2",
    scope: "user",
    id,
    origin: "tool",
  });
  if (!edit1.ok || edit1.action !== "updated" || edit1.versionId === null) {
    throw new Error("expected a versioned update");
  }
  const edit2 = await service.saveMemory(actor, {
    content: "v3",
    scope: "user",
    id,
    origin: "tool",
  });
  if (!edit2.ok || edit2.action !== "updated" || edit2.versionId === null) {
    throw new Error("expected a versioned update");
  }

  // The first edit's version is no longer the latest, so a guarded revert to it
  // refuses rather than restoring the unrelated newer content.
  expect(await service.revertMemory(actor, id, edit1.versionId)).toEqual({
    ok: false,
    code: "STALE",
  });
  expect((await service.listMemories(actor)).user[0]!.content).toBe("v3");

  // A guarded revert to the latest version unwinds exactly the last edit.
  expect(await service.revertMemory(actor, id, edit2.versionId)).toEqual({
    ok: true,
  });
  expect((await service.listMemories(actor)).user[0]!.content).toBe("v2");

  // An unguarded revert still works and ignores the version id.
  expect(await service.revertMemory(actor, id)).toEqual({ ok: true });
  expect((await service.listMemories(actor)).user[0]!.content).toBe("v3");
});

test("a forgotten memory is hidden, restorable, and absent once cleared", async () => {
  const actor = freshActor();
  const saved = await addUser(actor, "remember me");
  expect(await service.forgetMemory(actor, saved.memory.id)).toBe(true);
  expect((await service.listMemories(actor)).user).toHaveLength(0);
  expect(
    (await service.listMemories(actor, { includeDeleted: true })).user,
  ).toHaveLength(1);

  expect(await service.restoreMemory(actor, saved.memory.id)).toEqual({
    ok: true,
  });
  expect((await service.listMemories(actor)).user).toHaveLength(1);

  expect(await service.clearMemories(actor)).toBe(1);
  expect(
    (await service.listMemories(actor, { includeDeleted: true })).user,
  ).toHaveLength(0);
});

test("a clear and a concurrent save serialize behind the per-user lock", async () => {
  const actor = freshActor();
  for (let i = 0; i < 5; i++) await addUser(actor, `pre ${i}`);
  // Both the clear and the save take pg_advisory_xact_lock on the same user, so
  // they cannot interleave: the clear either runs first (its five rows go, the
  // save's one row remains) or after the save (all six go). A partial state —
  // the save's row surviving a clear that did not count it — is impossible.
  const [cleared] = await Promise.all([
    service.clearMemories(actor),
    service.saveMemory(actor, {
      content: "racing save",
      scope: "user",
      origin: "tool",
    }),
  ]);
  const remaining = (await service.listMemories(actor)).user.length;
  expect(
    (cleared === 5 && remaining === 1) || (cleared === 6 && remaining === 0),
  ).toBe(true);
});

test("the BYOK flag rises on a BYOK edit and is never cleared afterwards", async () => {
  const actor = freshActor();
  const added = await service.saveMemory(actor, {
    content: "non-byok fact",
    scope: "user",
    origin: "tool",
    fromByok: false,
  });
  if (!added.ok) throw new Error("expected add");
  const id = added.memory.id;
  expect(await byokFlag(id)).toBe(false);

  // A BYOK edit of a non-BYOK memory raises the flag.
  const raised = await service.saveMemory(actor, {
    content: "byok fact",
    scope: "user",
    id,
    origin: "tool",
    fromByok: true,
  });
  expect(raised.ok).toBe(true);
  expect(await byokFlag(id)).toBe(true);

  // A later non-BYOK edit cannot clear it.
  await service.saveMemory(actor, {
    content: "edited again",
    scope: "user",
    id,
    origin: "tool",
    fromByok: false,
  });
  expect(await byokFlag(id)).toBe(true);

  // Moving scope keeps it.
  await service.saveMemory(actor, {
    content: "moved to workspace",
    scope: "workspace",
    id,
    origin: "tool",
  });
  expect(await byokFlag(id)).toBe(true);

  // Revert, forget, and restore all keep it.
  expect(await service.revertMemory(actor, id)).toEqual({ ok: true });
  expect(await byokFlag(id)).toBe(true);
  expect(await service.forgetMemory(actor, id)).toBe(true);
  expect(await service.restoreMemory(actor, id)).toEqual({ ok: true });
  expect(await byokFlag(id)).toBe(true);
});

test("a duplicate save with BYOK provenance raises the flag without adding a row", async () => {
  const actor = freshActor();
  const added = await service.saveMemory(actor, {
    content: "shared note",
    scope: "user",
    origin: "tool",
    fromByok: false,
  });
  if (!added.ok) throw new Error("expected add");
  expect(await byokFlag(added.memory.id)).toBe(false);

  const again = await service.saveMemory(actor, {
    content: "  shared   NOTE. ",
    scope: "user",
    origin: "tool",
    fromByok: true,
  });
  expect(again.ok).toBe(true);
  if (!again.ok) throw new Error("unreachable");
  expect(again.action).toBe("unchanged");
  expect(again.memory.id).toBe(added.memory.id);
  expect(await byokFlag(added.memory.id)).toBe(true);
  expect((await service.listMemories(actor)).user).toHaveLength(1);
});

test("a workspace memory is keyed to its workspace and counted separately", async () => {
  const actor = freshActor();
  await service.saveMemory(actor, {
    content: "shared fact",
    scope: "user",
    origin: "tool",
  });
  await service.saveMemory(actor, {
    content: "shared fact",
    scope: "workspace",
    origin: "tool",
  });
  const list = await service.listMemories(actor);
  expect(list.user).toHaveLength(1);
  // Same normalized text, different scope: not a duplicate.
  expect(list.workspace).toHaveLength(1);
  expect(list.workspace[0]!.scope).toBe("workspace");
});

test("restoring into a scope that has since filled is refused for the limit", async () => {
  const actor = freshActor();
  const first = await addUser(actor, "the one forgotten");
  expect(await service.forgetMemory(actor, first.memory.id)).toBe(true);
  for (let i = 0; i < 20; i++) await addUser(actor, `filler ${i}`);
  expect(await service.restoreMemory(actor, first.memory.id)).toEqual({
    ok: false,
    code: "LIMIT",
  });
});

test("a scope-only update keeps the content and the earlier version", async () => {
  const actor = freshActor();
  const added = await addUser(actor, "first wording");
  const id = added.memory.id;
  await service.updateMemory(actor, id, {
    content: "second wording",
    origin: "manual",
  });
  const moved = await service.updateMemory(actor, id, {
    scope: "workspace",
    origin: "manual",
  });
  if (!moved.ok) throw new Error(`expected move, got ${moved.code}`);
  expect(moved.action).toBe("updated");
  expect(moved.memory.content).toBe("second wording");
  expect(moved.memory.scope).toBe("workspace");

  expect(await service.revertMemory(actor, id)).toEqual({ ok: true });
  const list = await service.listMemories(actor);
  expect(list.workspace[0]!.content).toBe("first wording");
});
