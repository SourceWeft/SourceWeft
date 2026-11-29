import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

/**
 * Public share links of a suspended creator, against real PostgreSQL (Issue
 * #783). Needs a database; runs under vitest.database.config.ts
 * (pnpm test:database).
 */

let schema: typeof import("@sourceweft/db");
let shares: typeof import("./store");
let suspensions: typeof import("../user-suspension/store");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("suspended_share");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  shares = await import("./store");
  suspensions = await import("../user-suspension/store");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
});

test("a suspended creator's links stop resolving and come back after", async () => {
  const teamId = randomUUID();
  const workspaceId = randomUUID();
  const suspended = randomUUID();
  const teammate = randomUUID();
  await schema.database.query(
    'insert into organization (id, name, slug, "createdAt") values ($1,$1,$1,now())',
    [teamId],
  );
  await schema.db.insert(schema.workspaces).values({
    id: workspaceId,
    organizationId: teamId,
    name: "Suspended share",
    slug: workspaceId,
  });

  async function link(createdBy: string | null) {
    const targetId = randomUUID();
    const token = randomUUID();
    await schema.db.insert(schema.shareLinks).values({
      id: randomUUID(),
      teamId,
      workspaceId,
      targetType: "artifact",
      targetId,
      token,
      isPublic: true,
      viewCount: 7,
      createdBy,
    });
    return { targetId, token };
  }
  const own = await link(suspended);
  const other = await link(teammate);
  // A link with no recorded creator belongs to nobody who can be suspended.
  const unowned = await link(null);
  const targetIds = [own.targetId, other.targetId, unowned.targetId];
  const allLive = new Map(
    [own, other, unowned].map((entry) => [entry.targetId, entry.token]),
  );
  const ownRow = () =>
    schema.db
      .select()
      .from(schema.shareLinks)
      .where(eq(schema.shareLinks.token, own.token));
  const before = await ownRow();

  assert.ok(await shares.findLiveShareByToken(own.token));
  assert.deepEqual(
    await shares.findPubliclySharedArtifactIds(targetIds),
    allLive,
  );

  await suspensions.suspensionRecord({
    actorUserId: "admin",
    targetUserId: suspended,
    reason: "spam",
  });

  assert.equal(await shares.findLiveShareByToken(own.token), null);
  assert.ok(await shares.findLiveShareByToken(other.token));
  assert.ok(await shares.findLiveShareByToken(unowned.token));
  assert.deepEqual(
    await shares.findPubliclySharedArtifactIds(targetIds),
    new Map([
      [other.targetId, other.token],
      [unowned.targetId, unowned.token],
    ]),
  );
  assert.deepEqual(await ownRow(), before);

  await suspensions.liftSuspensionRecord({
    actorUserId: "admin",
    targetUserId: suspended,
  });

  const restored = await shares.findLiveShareByToken(own.token);
  assert.equal(restored?.token, own.token);
  assert.equal(restored?.viewCount, 7);
  assert.deepEqual(
    await shares.findPubliclySharedArtifactIds(targetIds),
    allLive,
  );
  assert.deepEqual(await ownRow(), before);
});
