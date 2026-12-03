import assert from "node:assert/strict";
import { afterAll, beforeAll, test } from "vitest";
import { inArray } from "drizzle-orm";
import {
  type AdminPageQuery,
  adminPageQuerySchema,
} from "@sourceweft/contracts";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";

/**
 * The admin's listing queue against real PostgreSQL: the flagged skills that
 * are not public, followed by the public ones whose new version added flags,
 * paged as one list. The queue is unfiltered, so this file has a database to
 * itself. The cases run in order: the last one shrinks the queue. Needs a
 * database; runs under vitest.database.config.ts (pnpm test:database).
 */

let data: typeof import("@sourceweft/db");
let autoList: typeof import("./auto-list");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

// More than the auto-listing job's batch, which must not cap the queue.
const flaggedIds = Array.from(
  { length: 201 },
  (_, i) => `flagged-${String(i).padStart(3, "0")}`,
);
// In queue order: by the current version's time, then by its id.
const escalated = [
  { id: "escalated-c", at: new Date("2025-06-01T00:00:00.000Z") },
  { id: "escalated-a", at: new Date("2025-06-02T00:00:00.000Z") },
  { id: "escalated-b", at: new Date("2025-06-02T00:00:00.000Z") },
];
const currentVersionId = (skillId: string) => `${skillId}-current`;
// The flagged half is oldest first, and the skills' times run against their
// ids: it starts at `flagged-200`, so ordering by id alone would fail.
const queueOrder = [
  ...[...flaggedIds].reverse(),
  ...escalated.map((entry) => entry.id),
].map(currentVersionId);

function definitionRow(
  id: string,
  visibility: "public" | "restricted",
  createdAt: Date,
) {
  return {
    id,
    slug: id,
    sourceType: "registry_github" as const,
    displayName: id,
    description: "A queued skill.",
    visibility,
    createdAt,
  };
}

function versionRow(input: {
  id: string;
  skillId: string;
  version: string;
  isCurrent: boolean;
  createdAt: Date;
  flags: string[];
}) {
  const { flags, ...row } = input;
  return {
    ...row,
    status: "published" as const,
    storageType: "db_text" as const,
    storagePointer: `github:fixture/skills@${"a".repeat(40)}#${row.skillId}`,
    contentHash: "hash",
    publishedAt: row.createdAt,
    manifestJson: {
      slug: row.skillId,
      displayName: row.skillId,
      description: "A queued skill.",
      version: row.version,
      visibility: "restricted" as const,
      categories: [],
      registry: {
        identifier: `gh:fixture/skills/${row.skillId}`,
        sourceUrl: "https://github.com/fixture/skills",
        repoUrl: "https://github.com/fixture/skills",
        submittedBy: "queue-owner",
        provenance: {
          defaultBranch: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
        capability: "prompt-only" as const,
        scan: { reviewRequired: false, flags },
        fileManifest: [],
      },
    },
  };
}

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("listing_queue");
  process.env.DATABASE_URL = isolated.url;
  data = await import("@sourceweft/db");
  autoList = await import("./auto-list");

  // Later than every escalated version: the queue is two halves, not one
  // sort by time.
  const flaggedAt = (i: number) =>
    new Date(Date.UTC(2026, 0, 1, 0, 0, 200 - i));
  await data.db
    .insert(data.skillDefinitions)
    .values([
      ...flaggedIds.map((id, i) =>
        definitionRow(id, "restricted", flaggedAt(i)),
      ),
      ...escalated.map((entry) =>
        definitionRow(entry.id, "public", new Date("2025-01-01T00:00:00.000Z")),
      ),
    ]);
  await data.db.insert(data.skillVersions).values([
    ...flaggedIds.map((id, i) =>
      versionRow({
        id: currentVersionId(id),
        skillId: id,
        version: "1.0.0",
        isCurrent: true,
        createdAt: flaggedAt(i),
        flags: ["binary:executable"],
      }),
    ),
    ...escalated.flatMap((entry) => [
      versionRow({
        id: `${entry.id}-previous`,
        skillId: entry.id,
        version: "1.0.0",
        isCurrent: false,
        createdAt: new Date("2025-01-01T00:00:00.000Z"),
        flags: [],
      }),
      versionRow({
        id: currentVersionId(entry.id),
        skillId: entry.id,
        version: "2.0.0",
        isCurrent: true,
        createdAt: entry.at,
        flags: ["egress:fetch"],
      }),
    ]),
  ]);
  // The market modules are a large import graph on a busy machine.
}, 180_000);

afterAll(async () => {
  if (data) await data.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

function list(query: Record<string, number> = {}) {
  const input: AdminPageQuery = adminPageQuerySchema.parse(query);
  return autoList.listSkillListingQueue(input);
}

const idsOf = (result: Awaited<ReturnType<typeof list>>) =>
  result.items.map((item) => item.skillVersionId);

test("the total and the count cover both halves in full", async () => {
  const first = await list();

  assert.equal(first.total, 204);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 20);
  assert.deepEqual(idsOf(first), queueOrder.slice(0, 20));
  assert.equal(await autoList.countSkillListingQueue(), 204);
});

test("a page that straddles the two halves ends one and starts the other", async () => {
  const third = await list({ page: 3, pageSize: 100 });

  assert.deepEqual(idsOf(third), queueOrder.slice(200));
  assert.deepEqual(
    third.items.map((item) => item.reason),
    ["flagged", "new-version-flags", "new-version-flags", "new-version-flags"],
  );
  assert.deepEqual(third.items[1]!.changes!.newFlags, ["egress:fetch"]);
  assert.equal(third.total, 204);

  assert.deepEqual(await list({ page: 4, pageSize: 100 }), {
    items: [],
    total: 204,
    page: 4,
    pageSize: 100,
  });
});

test("walking every page meets each entry once, in order", async () => {
  const seen: string[] = [];
  for (let page = 1; page <= 11; page += 1) {
    seen.push(...idsOf(await list({ page, pageSize: 20 })));
  }

  assert.equal(new Set(seen).size, 204);
  assert.deepEqual(seen, queueOrder);
});

test("a page past the first half starts part-way into the second", async () => {
  // Nineteen flagged skills left, so page 2 opens on the second public one.
  await data.db
    .delete(data.skillDefinitions)
    .where(inArray(data.skillDefinitions.id, flaggedIds.slice(19)));

  const second = await list({ page: 2, pageSize: 20 });

  assert.equal(second.total, 22);
  assert.deepEqual(idsOf(second), queueOrder.slice(-2));
});
