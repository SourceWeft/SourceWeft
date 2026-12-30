import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import {
  type AdminPageQuery,
  adminPageQuerySchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * The MCP review queue against real PostgreSQL: one page of the servers in
 * review, newest first and then by id. The queue is unfiltered, so this file
 * has a database to itself and empties it before each case. Needs a database;
 * runs under vitest.database.config.ts (pnpm test:database).
 */

let data: typeof import("@sourceweft/db");
let review: typeof import("./review");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("mcp_review");
  process.env.DATABASE_URL = isolated.url;
  data = await import("@sourceweft/db");
  review = await import("./review");
}, 180_000);

afterAll(async () => {
  if (data) await data.closeDatabase();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

beforeEach(async () => {
  // Versions go with their server.
  await data.db.delete(data.mcpServers);
});

/** A server and its one version, both in `status`; the server's id is `id`. */
async function insertServer(
  id: string,
  createdAt: Date,
  status: "reviewing" | "published" = "reviewing",
): Promise<void> {
  await data.db.insert(data.mcpServers).values({
    id,
    identifier: `io.github.fixture/${id}`,
    name: id,
    status,
    visibility: "public",
    createdAt,
  });
  await data.db.insert(data.mcpServerVersions).values({
    id: `${id}-version`,
    serverId: id,
    version: "1.0.0",
    status,
    provenanceJson: {
      submittedBy: `submitter-${id}`,
      scan: { flags: [`flag-${id}`] },
    },
  });
}

function list(query: Record<string, number> = {}) {
  const input: AdminPageQuery = adminPageQuerySchema.parse(query);
  return review.listReviewQueue(input);
}

const identifiersOf = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => item.identifier);

const numbered = (prefix: string) =>
  Array.from(
    { length: 21 },
    (_, i) => `${prefix}-${String(i).padStart(2, "0")}`,
  );

const identifier = (id: string) => `io.github.fixture/${id}`;

test("an empty queue is an empty first page", async () => {
  assert.deepEqual(await list(), {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
  });
});

test("pages the servers in review, newest first, with the total on every page", async () => {
  const ids = numbered("paged");
  // Time runs against the ids, so newest first is `paged-00` first: ordering
  // by id alone would give the reverse.
  for (const [i, id] of ids.entries()) {
    await insertServer(id, new Date(Date.UTC(2026, 0, 1, 0, 0, 20 - i)));
  }
  await insertServer("elsewhere", new Date(Date.UTC(2026, 1, 1)), "published");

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
  assert.deepEqual(pages.flatMap(identifiersOf), ids.map(identifier));
  // A later page reads its own versions' scan and submitter.
  assert.deepEqual(pages[1]!.items[0]!.flags, ["flag-paged-20"]);
  assert.equal(pages[1]!.items[0]!.submittedBy, "submitter-paged-20");
});

test("servers submitted at the same moment follow their ids, each once", async () => {
  const ids = numbered("tied");
  const at = new Date("2026-01-01T00:00:00.000Z");
  // Inserted out of order, so the order is the query's own.
  for (const id of [...ids.slice(10), ...ids.slice(0, 10)]) {
    await insertServer(id, at);
  }

  const pages = await Promise.all([list({ page: 1 }), list({ page: 2 })]);

  assert.deepEqual(
    pages.flatMap(identifiersOf),
    [...ids].reverse().map(identifier),
  );
});
