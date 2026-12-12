import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIsolatedTestDatabase } from "../../../test/isolated-database";
import type { TidyUnit } from "./state";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let schema: typeof import("@sourceweft/db");
let state: typeof import("./state");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("memory_tidy_state");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  state = await import("./state");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.closeDatabase();
  await isolated?.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

function freshUnit(): TidyUnit {
  return {
    userId: randomUUID(),
    teamId: randomUUID(),
    workspaceId: randomUUID(),
  };
}

test("readTidyState returns null before anything is written", async () => {
  expect(await state.readTidyState(schema.db, freshUnit())).toBeNull();
});

test("recordTidied sets the watermark and clears the backoff", async () => {
  const unit = freshUnit();
  const now = new Date("2026-06-01T00:00:00Z");
  await state.holdTidy(schema.db, unit, {
    attempts: 2,
    nextAttemptAt: new Date("2026-06-01T01:00:00Z"),
    lastErrorCode: "BOOM",
  });
  await state.recordTidied(schema.db, unit, now);

  const row = await state.readTidyState(schema.db, unit);
  expect(row?.lastTidiedAt.getTime()).toBe(now.getTime());
  expect(row?.attempts).toBe(0);
  expect(row?.nextAttemptAt).toBeNull();
});

test("deferTidy parks a new unit at the sentinel and only moves nextAttemptAt after", async () => {
  const unit = freshUnit();
  const first = new Date("2026-06-02T00:00:00Z");
  await state.deferTidy(schema.db, unit, first);
  let row = await state.readTidyState(schema.db, unit);
  expect(row?.lastTidiedAt.getTime()).toBe(
    state.SENTINEL_LAST_TIDIED_AT.getTime(),
  );
  expect(row?.nextAttemptAt?.getTime()).toBe(first.getTime());

  // A real tidy, then a later defer must keep the real watermark.
  const tidied = new Date("2026-06-03T00:00:00Z");
  await state.recordTidied(schema.db, unit, tidied);
  const second = new Date("2026-06-04T00:00:00Z");
  await state.deferTidy(schema.db, unit, second);
  row = await state.readTidyState(schema.db, unit);
  expect(row?.lastTidiedAt.getTime()).toBe(tidied.getTime());
  expect(row?.nextAttemptAt?.getTime()).toBe(second.getTime());
});

test("holdTidy bumps attempts and the retry time without moving the watermark", async () => {
  const unit = freshUnit();
  const tidied = new Date("2026-06-05T00:00:00Z");
  await state.recordTidied(schema.db, unit, tidied);
  const retryAt = new Date("2026-06-05T00:05:00Z");
  await state.holdTidy(schema.db, unit, {
    attempts: 1,
    nextAttemptAt: retryAt,
    lastErrorCode: "UPSTREAM",
  });
  const row = await state.readTidyState(schema.db, unit);
  expect(row?.lastTidiedAt.getTime()).toBe(tidied.getTime());
  expect(row?.attempts).toBe(1);
  expect(row?.nextAttemptAt?.getTime()).toBe(retryAt.getTime());
});
