import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import {
  type ListSkillCollectionsAdminInput,
  listSkillCollectionsAdminQuerySchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

/**
 * The admin's collection list against real PostgreSQL: one page of collections
 * by position, title and id, each with its own skills. The list is unfiltered,
 * so this file has a database to itself and empties it before each case. Needs
 * a database; runs under vitest.database.config.ts (pnpm test:database).
 */

let data: typeof import("@sourceweft/db");
let collections: typeof import("./collections");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("skill_collections");
  process.env.DATABASE_URL = isolated.url;
  data = await import("@sourceweft/db");
  collections = await import("./collections");
  // The market modules are a large import graph on a busy machine.
}, 180_000);

afterAll(async () => {
  if (data) await data.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

beforeEach(async () => {
  // Items go with their collection.
  await data.db.delete(data.skillCollections);
});

async function insertCollection(
  id: string,
  options: { position?: number; title?: string } = {},
): Promise<void> {
  await data.db.insert(data.skillCollections).values({
    id,
    slug: id,
    title: options.title ?? id,
    position: options.position ?? 0,
  });
}

async function insertSkill(id: string): Promise<void> {
  await data.db.insert(data.skillDefinitions).values({
    id,
    slug: id,
    sourceType: "registry_github",
    displayName: id,
    description: "A skill in a collection.",
    visibility: "public",
  });
}

function list(query: Record<string, string | number> = {}) {
  const input: ListSkillCollectionsAdminInput =
    listSkillCollectionsAdminQuerySchema.parse(query);
  return collections.listSkillCollectionsForAdmin(input);
}

const idsOf = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => item.id);

const numbered = (prefix: string) =>
  Array.from(
    { length: 21 },
    (_, i) => `${prefix}-${String(i).padStart(2, "0")}`,
  );

test("no collections is an empty first page", async () => {
  assert.deepEqual(await list(), {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
  });
});

test("pages the collections, with the total on every page", async () => {
  for (const id of numbered("paged")) await insertCollection(id);

  const pages = await Promise.all([1, 2, 3].map((page) => list({ page })));

  assert.deepEqual(
    pages.map((page) => page.items.length),
    [20, 1, 0],
  );
  assert.deepEqual(
    pages.map((page) => [page.total, page.page, page.pageSize]),
    [
      [21, 1, 20],
      [21, 2, 20],
      [21, 3, 20],
    ],
  );
});

test("orders by position, then title", async () => {
  await insertCollection("order-a", { position: 2, title: "Alpha" });
  await insertCollection("order-b", { position: 1, title: "Zulu" });
  await insertCollection("order-c", { position: 1, title: "Mike" });

  assert.deepEqual(idsOf(await list()), ["order-c", "order-b", "order-a"]);
});

test("ties on position and title come in id order, once each", async () => {
  // Inserted out of order; 21 of them so the tie crosses a page boundary.
  const ids = numbered("tied");
  for (const id of [...ids].reverse()) {
    await insertCollection(id, { position: 3, title: "Same title" });
  }

  const first = await list({ page: 1 });
  const second = await list({ page: 2 });

  assert.deepEqual([...idsOf(first), ...idsOf(second)], ids);
});

test("each collection on the page has its own skills, in their order", async () => {
  const ids = numbered("filled");
  for (const [position, id] of ids.entries()) {
    await insertCollection(id, { position });
  }
  for (const id of ["skill-one", "skill-two", "skill-three"]) {
    await insertSkill(id);
  }
  await data.db.insert(data.skillCollectionItems).values([
    { collectionId: ids[0]!, skillId: "skill-two", position: 1 },
    { collectionId: ids[0]!, skillId: "skill-one", position: 0 },
    { collectionId: ids[1]!, skillId: "skill-three", position: 0 },
    { collectionId: ids[20]!, skillId: "skill-one", position: 0 },
  ]);

  const skillsOf = (result: Awaited<ReturnType<typeof list>>) =>
    result.items.map((item) => item.items.map((skill) => skill.skillId));
  const first = skillsOf(await list({ page: 1 }));

  assert.deepEqual(first.slice(0, 3), [
    ["skill-one", "skill-two"],
    ["skill-three"],
    [],
  ]);
  assert.equal(first.flat().length, 3);
  assert.deepEqual(skillsOf(await list({ page: 2 })), [["skill-one"]]);
});
