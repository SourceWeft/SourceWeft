import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";
import { getBuiltinSkillBySlug } from "./builtin";

let isolated:
  Awaited<ReturnType<typeof createIsolatedTestDatabase>> | undefined;
let database: typeof import("@sourceweft/db");
let repository: typeof import("./repository");
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("report_install");
  process.env.DATABASE_URL = isolated.url;
  database = await import("@sourceweft/db");
  repository = await import("./repository");
}, 120_000);

afterAll(async () => {
  if (database) await database.database.end();
  if (isolated) await isolated.close();
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
});

async function sync(slug: string, overrides?: { managed: boolean }) {
  const skill = await getBuiltinSkillBySlug(slug);
  assert.ok(skill);
  await repository.syncBuiltinSkillMetadata({
    slug: skill.slug,
    displayName: skill.displayName,
    description: skill.description,
    visibility: skill.visibility,
    version: skill.version,
    storagePointer: skill.storagePointer,
    contentHash: skill.contentHash,
    manifestJson: { ...skill.manifestJson, ...overrides },
  });
}

test("report is available without installing, and installs made while it was opt-in stop counting", async () => {
  const scope = {
    teamId: `skill-team-${randomUUID()}`,
    workspaceId: `skill-ws-${randomUUID()}`,
  };
  await database.db.insert(database.workspaces).values({
    id: scope.workspaceId,
    organizationId: scope.teamId,
    name: "Report tests",
    slug: randomUUID(),
  });
  const find = (name: string) =>
    repository.findInstallableSkillsByName({
      ...scope,
      userId: "report-user",
      name,
    });

  // The earlier release: both are opt-in, and this workspace installs both.
  await sync("report", { managed: true });
  await sync("feynman");
  for (const name of ["report", "feynman"]) {
    const [candidate] = await find(name);
    assert.ok(candidate, name);
    await repository.upsertWorkspaceSkill({
      ...scope,
      skillId: candidate.definition.id,
      skillVersionId: candidate.version.id,
      enabledBy: "report-user",
      installedVia: "user",
    });
  }

  // This release boots: report is built in for everyone, feynman stays opt-in.
  await sync("report");
  await sync("feynman");

  assert.deepEqual(
    (await repository.listWorkspaceInstalledSkills(scope)).map(
      (item) => item.slug,
    ),
    ["feynman"],
  );
  assert.equal(
    (await repository.listEnabledWorkspaceSkillRecords(scope)).length,
    1,
  );
  assert.deepEqual(await find("report"), []);
  const report = await getBuiltinSkillBySlug("report");
  assert.equal(report?.manifestJson.managed, false);
  assert.equal(report?.manifestJson.defaultEnabled, false);
});
