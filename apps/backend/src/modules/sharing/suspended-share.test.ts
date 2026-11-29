import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

/**
 * The SQL the two public share reads send. No database: the real schema runs
 * through drizzle's proxy driver, which records each statement. What the
 * statements return is covered by suspended-share.database.test.ts.
 */

const statements = vi.hoisted(() => [] as string[]);

vi.mock("@sourceweft/db", async () => {
  const schema = await import("@sourceweft/db/schema");
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return {
    ...schema,
    db: drizzle(async (statement) => {
      statements.push(statement);
      return { rows: [] };
    }),
  };
});

import { findLiveShareByToken, findPubliclySharedArtifactIds } from "./store";

const CREATOR_NOT_SUSPENDED =
  'not exists (select 1 from "user_suspensions" where "user_suspensions"."user_id" = "share_links"."created_by")';

beforeEach(() => {
  statements.length = 0;
});

test("the token read skips links whose creator is suspended", async () => {
  await findLiveShareByToken("token");

  assert.equal(statements.length, 1);
  assert.ok(statements[0]!.includes(CREATOR_NOT_SUSPENDED), statements[0]);
});

test("the public artifact lookup skips links whose creator is suspended", async () => {
  await findPubliclySharedArtifactIds(["artifact"]);

  assert.equal(statements.length, 1);
  assert.ok(statements[0]!.includes(CREATOR_NOT_SUSPENDED), statements[0]);
});
