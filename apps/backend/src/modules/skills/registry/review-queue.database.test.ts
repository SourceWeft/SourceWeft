import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import {
  type AdminPageQuery,
  adminPageQuerySchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

/**
 * The registry review queue against real PostgreSQL: one page of draft
 * versions, newest first and then by id. The queue is unfiltered, so this file
 * has a database to itself and empties it before each case. Needs a database;
 * runs under vitest.database.config.ts (pnpm test:database).
 */

let data: typeof import("@sourceweft/db");
let review: typeof import("./review");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("review_queue");
  process.env.DATABASE_URL = isolated.url;
  data = await import("@sourceweft/db");
  review = await import("./review");
  // The market modules are a large import graph on a busy machine.
}, 180_000);

afterAll(async () => {
  if (data) await data.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

beforeEach(async () => {
  // Versions go with their definition.
  await data.db.delete(data.skillDefinitions);
});

/** A submitted skill whose one version waits for review; the ids are `id`. */
async function insertDraft(id: string, createdAt: Date): Promise<void> {
  await data.db.insert(data.skillDefinitions).values({
    id,
    slug: id,
    sourceType: "registry_github",
    displayName: id,
    description: "A submitted skill.",
    visibility: "restricted",
  });
  await data.db.insert(data.skillVersions).values({
    id,
    skillId: id,
    version: "1.0.0",
    status: "draft",
    storageType: "db_text",
    storagePointer: `github:fixture/skills@${"a".repeat(40)}#${id}`,
    contentHash: "hash",
    createdAt,
    manifestJson: {
      slug: id,
      displayName: id,
      description: "A submitted skill.",
      version: "1.0.0",
      visibility: "restricted",
      categories: [],
    },
  });
}

function list(query: Record<string, number> = {}) {
  const input: AdminPageQuery = adminPageQuerySchema.parse(query);
  return review.listRegistryReviewQueue(input);
}

const idsOf = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => item.skillVersionId);

const numbered = (prefix: string) =>
  Array.from(
    { length: 21 },
    (_, i) => `${prefix}-${String(i).padStart(2, "0")}`,
  );

test("an empty queue is an empty first page", async () => {
  assert.deepEqual(await list(), {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
  });
});

test("pages the drafts, newest first, with the total on every page", async () => {
  const ids = numbered("paged");
  // Time runs against the ids, so newest first is `paged-00` first: ordering
  // by id alone would give the reverse.
  for (const [i, id] of ids.entries()) {
    await insertDraft(id, new Date(Date.UTC(2026, 0, 1, 0, 0, 20 - i)));
  }

  const pages = await Promise.all(
    [1, 2, 3].map((page) => list({ page, pageSize: 20 })),
  );

  assert.deepEqual(
    pages.map((page) => page.items.length),
    [20, 1, 0],
  );
  assert.deepEqual(
    pages.map((page) => page.total),
    [21, 21, 21],
  );
  assert.deepEqual(
    pages.map((page) => [page.page, page.pageSize]),
    [
      [1, 20],
      [2, 20],
      [3, 20],
    ],
  );
  assert.deepEqual(pages.flatMap(idsOf), ids);
});

test("drafts created at the same moment follow their ids, each once", async () => {
  const ids = numbered("tied");
  const at = new Date("2026-01-01T00:00:00.000Z");
  // Inserted out of order, so the order is the query's own.
  for (const id of [...ids.slice(10), ...ids.slice(0, 10)]) {
    await insertDraft(id, at);
  }

  const pages = await Promise.all([list({ page: 1 }), list({ page: 2 })]);

  assert.deepEqual(pages.flatMap(idsOf), [...ids].reverse());
});
