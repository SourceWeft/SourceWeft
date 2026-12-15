import { and, asc, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type {
  AdminPage,
  AdminPageQuery,
  SkillListingQueueReason,
} from "@sourceweft/contracts";
import { db, skillDefinitions, skillVersions } from "@sourceweft/db";
import { logger } from "../../../shared/logger";
import {
  changelogVersion,
  diffSkillVersions,
  type SkillVersionChangelog,
} from "./changelog";
import { recordSkillMarketEvent } from "./events";
import { AUTO_LISTABLE_FLAGS } from "../registry/scan";
import {
  listSkillPublicly,
  prepareSkillListing,
  SKILL_AUTO_LIST_ACTOR,
} from "./listing";

/**
 * A skill whose scan found nothing hostile goes public on its own.
 *
 * The signal is already in the data: ingest triage publishes a version the scan
 * did not hold back and leaves an unknown flag as a `draft` for review
 * (`registry/guard.ts`). So "has a published current version" *is* "passed the
 * scan", and this pass needs no hook in the ingest pipeline — it just looks for
 * skills in that state that are not public yet.
 *
 * Flags that describe what a skill does (reads an API key, posts to a host,
 * asks for a shell tool) do not stop it: they are shown on the skill's page,
 * where the reader sees them before installing. A bundled binary still does
 * (`registry/scan.ts`, `AUTO_LISTABLE_FLAGS`): opaque code is not something a
 * page can describe, so such a skill waits in the listing queue below for an
 * admin, who decides with the flag in front of them.
 */

/**
 * How long a freshly published version waits before it lists itself: a window
 * for the provenance sweep and market admins to act on it before anyone else
 * can see it, rather than the pass publishing it seconds after the import
 * finished. (Whoever imported an unclaimed skill has no say in this; only a
 * claimed skill's author does, through `setOwnerSkillListing`.)
 */
const AUTO_LIST_GRACE_MINUTES = 10;

/** Most skills listed in one pass; the rest wait for the next tick. */
const AUTO_LIST_BATCH_SIZE = 200;

/**
 * A flag outside `AUTO_LISTABLE_FLAGS` makes the current version one an admin
 * must list. No flags at all is listable too.
 */
const heldFlagCount = sql`(
  select count(*) from jsonb_array_elements_text(coalesce(${skillVersions.manifestJson}->'registry'->'scan'->'flags', '[]'::jsonb)) as flag(name)
  where flag.name not in (${sql.join(
    AUTO_LISTABLE_FLAGS.map((flag) => sql`${flag}`),
    sql`, `,
  )})
)`;

function publishedCurrentVersion(
  flags: "listable" | "held",
  options: { settled?: boolean } = {},
) {
  const settled = options.settled
    ? sql`and ${skillVersions.publishedAt} <= now() - make_interval(mins => ${AUTO_LIST_GRACE_MINUTES})`
    : sql``;
  return sql`exists (
    select 1 from ${skillVersions}
    where ${skillVersions.skillId} = ${skillDefinitions.id}
      and ${skillVersions.isCurrent} = true
      and ${skillVersions.status} = 'published'
      and ${skillVersions.manifestJson}->>'listing' is distinct from 'hidden'
      and ${skillVersions.manifestJson}->'registry'->'provenance' is not null
      and ${heldFlagCount} ${flags === "listable" ? sql`= 0` : sql`> 0`}
      ${settled}
  )`;
}

/**
 * Narrows a pass to these skills; the scheduler passes nothing. `skipGrace` is
 * for a caller that knows the wait is over for another reason.
 */
type AutoListScope = { onlySkillIds?: string[]; skipGrace?: boolean };

export async function listAutoListCandidateIds(scope: AutoListScope = {}) {
  const rows = await db
    .select({ id: skillDefinitions.id })
    .from(skillDefinitions)
    .where(
      and(
        eq(skillDefinitions.sourceType, "registry_github"),
        eq(skillDefinitions.status, "active"),
        eq(skillDefinitions.visibility, "restricted"),
        eq(skillDefinitions.listingHold, false),
        publishedCurrentVersion("listable", { settled: !scope.skipGrace }),
        scope.onlySkillIds
          ? inArray(skillDefinitions.id, scope.onlySkillIds)
          : undefined,
      ),
    )
    .orderBy(asc(skillDefinitions.createdAt), asc(skillDefinitions.id))
    .limit(AUTO_LIST_BATCH_SIZE);
  return rows.map((row) => row.id);
}

export type SkillListingQueueEntry = {
  skillId: string;
  skillVersionId: string;
  slug: string;
  displayName: string;
  description: string;
  submittedBy: string | null;
  capability: "prompt-only" | "executable" | null;
  license: string | null;
  sourceUrl: string | null;
  flags: string[];
  createdAt: string;
  reason: SkillListingQueueReason;
  visibility: "public" | "restricted";
  /** For a new version of a public skill: what it changed from the last one. */
  changes: SkillVersionChangelog | null;
};

/**
 * Two kinds of skill wait for an admin here:
 *
 * - Usable by whoever imported them but carrying a flag the page cannot
 *   explain away (a bundled binary), so going public is an admin's decision:
 *   list it, or withdraw it (which holds it and takes it out of this queue).
 * - Already public, whose current version brought scan flags or scripts the
 *   version before it did not have. Taking it down on its own would punish
 *   every author for every update; leaving it unseen would let a skill turn
 *   into something else after it was trusted. So it stays public and an admin
 *   looks: keep it (`acknowledgeSkillVersion`) or withdraw it.
 *
 * The queue is the first kind followed by the second, each in its own order,
 * and a page is one slice of that: only its rows are read.
 */
export async function listSkillListingQueue({
  page,
  pageSize,
}: AdminPageQuery): Promise<AdminPage<SkillListingQueueEntry>> {
  const counts = await countListingQueueHalves();
  const offset = (page - 1) * pageSize;
  // How much of the page each half holds, and where the second half starts.
  const fromUnlisted = Math.max(
    0,
    Math.min(pageSize, counts.unlisted - offset),
  );
  const updatedOffset = Math.max(0, offset - counts.unlisted);
  const fromUpdated = Math.max(
    0,
    Math.min(pageSize - fromUnlisted, counts.updated - updatedOffset),
  );
  const [unlisted, updated] = await Promise.all([
    fromUnlisted > 0 ? listFlaggedUnlistedSkills(fromUnlisted, offset) : [],
    fromUpdated > 0
      ? listEscalatedPublicSkills(fromUpdated, updatedOffset)
      : [],
  ]);
  return {
    items: [...unlisted, ...updated],
    total: counts.unlisted + counts.updated,
    page,
    pageSize,
  };
}

/**
 * How many entries the whole queue holds, without building them: the admin
 * navigation asks on every admin page.
 */
export async function countSkillListingQueue(): Promise<number> {
  const counts = await countListingQueueHalves();
  return counts.unlisted + counts.updated;
}

async function countListingQueueHalves() {
  const [[unlisted], [updated]] = await Promise.all([
    db
      .select({ total: count() })
      .from(skillDefinitions)
      .innerJoin(skillVersions, currentVersionOfSkill())
      .where(isFlaggedUnlisted()),
    db
      .select({ total: count() })
      .from(skillDefinitions)
      .innerJoin(skillVersions, currentPublishedVersionOfSkill())
      .innerJoin(previousVersion, isPreviousVersion())
      .where(isEscalatedPublic()),
  ]);
  return { unlisted: unlisted?.total ?? 0, updated: updated?.total ?? 0 };
}

const isFlaggedUnlisted = () =>
  and(
    eq(skillDefinitions.sourceType, "registry_github"),
    eq(skillDefinitions.status, "active"),
    eq(skillDefinitions.visibility, "restricted"),
    eq(skillDefinitions.listingHold, false),
    publishedCurrentVersion("held"),
  );

const currentVersionOfSkill = () =>
  and(
    eq(skillVersions.skillId, skillDefinitions.id),
    eq(skillVersions.isCurrent, true),
  );

/** The columns an entry is built from; a version's SKILL.md is not one. */
const entryVersionColumns = {
  id: skillVersions.id,
  manifestJson: skillVersions.manifestJson,
  createdAt: skillVersions.createdAt,
};

async function listFlaggedUnlistedSkills(
  limit: number,
  offset: number,
): Promise<SkillListingQueueEntry[]> {
  const rows = await db
    .select({ definition: skillDefinitions, version: entryVersionColumns })
    .from(skillDefinitions)
    .innerJoin(skillVersions, currentVersionOfSkill())
    .where(isFlaggedUnlisted())
    .orderBy(asc(skillDefinitions.createdAt), asc(skillDefinitions.id))
    .limit(limit)
    .offset(offset);
  return rows.map(({ definition, version }) => {
    const registry = version.manifestJson.registry;
    return {
      skillId: definition.id,
      skillVersionId: version.id,
      slug: definition.slug,
      displayName: definition.displayName,
      description: definition.description,
      submittedBy: definition.ownerUserId,
      capability: registry?.capability ?? null,
      license: registry?.license ?? null,
      sourceUrl: registry?.sourceUrl ?? null,
      flags: registry?.scan.flags ?? [],
      createdAt: definition.createdAt.toISOString(),
      reason: "flagged" as const,
      visibility: "restricted" as const,
      changes: null,
    };
  });
}

const previousVersion = alias(skillVersions, "previous_version");

const currentPublishedVersionOfSkill = () =>
  and(currentVersionOfSkill(), eq(skillVersions.status, "published"));

/** The latest published version created before the current one. */
const isPreviousVersion = () =>
  sql`${previousVersion.id} = (
    select earlier.id from ${skillVersions} earlier
    where earlier.skill_id = ${skillDefinitions.id}
      and earlier.status = 'published'
      and earlier.id <> ${skillVersions.id}
      and earlier.created_at < ${skillVersions.createdAt}
    order by earlier.created_at desc, earlier.id desc
    limit 1
  )`;

// Reads only the generated columns, never `manifest_json`: this runs against
// every public skill that has a previous version.
const isEscalatedPublic = () =>
  and(
    eq(skillDefinitions.sourceType, "registry_github"),
    eq(skillDefinitions.status, "active"),
    eq(skillDefinitions.visibility, "public"),
    eq(skillVersions.listingAcknowledged, false),
    sql`(
      not ${previousVersion.scanFlags} @> ${skillVersions.scanFlags}
      or not ${previousVersion.scriptPaths} @> ${skillVersions.scriptPaths}
    )`,
  );

/**
 * Public community skills whose current version carries a scan flag or ships a
 * script that the published version before it did not, and that no admin has
 * kept since. "Before it" is the latest published version created earlier —
 * the version the workspace update notice and the public changelog compare
 * with too.
 */
async function listEscalatedPublicSkills(
  limit: number,
  offset: number,
): Promise<SkillListingQueueEntry[]> {
  const rows = await db
    .select({
      definition: skillDefinitions,
      version: {
        ...entryVersionColumns,
        storagePointer: skillVersions.storagePointer,
      },
      previous: {
        storagePointer: previousVersion.storagePointer,
        manifestJson: previousVersion.manifestJson,
      },
    })
    .from(skillDefinitions)
    .innerJoin(skillVersions, currentPublishedVersionOfSkill())
    .innerJoin(previousVersion, isPreviousVersion())
    .where(isEscalatedPublic())
    .orderBy(asc(skillVersions.createdAt), asc(skillVersions.id))
    .limit(limit)
    .offset(offset);
  return rows.map(({ definition, version, previous }) => {
    const registry = version.manifestJson.registry;
    const changes = diffSkillVersions(
      changelogVersion(previous),
      changelogVersion(version),
    );
    return {
      skillId: definition.id,
      skillVersionId: version.id,
      slug: definition.slug,
      displayName: definition.displayName,
      description: definition.description,
      submittedBy: definition.ownerUserId,
      capability: registry?.capability ?? null,
      license: registry?.license ?? null,
      sourceUrl: registry?.sourceUrl ?? null,
      flags: registry?.scan.flags ?? [],
      // When the version arrived, which is what the admin is deciding about.
      createdAt: version.createdAt.toISOString(),
      reason:
        changes.newFlags.length > 0
          ? "new-version-flags"
          : "new-version-scripts",
      visibility: "public" as const,
      changes,
    };
  });
}

/**
 * The admin keeps a public skill whose new version entered the queue. Recorded
 * on that version's manifest (`market.acknowledgedAt`/`acknowledgedBy`), so the
 * decision is about this content: the next version that adds flags or scripts
 * asks again. null when the version is not the current published version of a
 * public community skill — nothing is waiting on it.
 */
export async function acknowledgeSkillVersion(input: {
  skillVersionId: string;
  actorUserId: string;
}): Promise<{
  skillId: string;
  skillVersionId: string;
  acknowledgedAt: string;
} | null> {
  const acknowledgedAt = new Date().toISOString();
  const [row] = await db
    .update(skillVersions)
    .set({
      manifestJson: sql`jsonb_set(${skillVersions.manifestJson}, '{market}', coalesce(${skillVersions.manifestJson}->'market', '{}'::jsonb) || jsonb_build_object('acknowledgedAt', ${acknowledgedAt}::text, 'acknowledgedBy', ${input.actorUserId}::text))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(skillVersions.id, input.skillVersionId),
        eq(skillVersions.isCurrent, true),
        eq(skillVersions.status, "published"),
        sql`exists (
          select 1 from ${skillDefinitions}
          where ${skillDefinitions.id} = ${skillVersions.skillId}
            and ${skillDefinitions.sourceType} = 'registry_github'
            and ${skillDefinitions.status} = 'active'
            and ${skillDefinitions.visibility} = 'public'
        )`,
      ),
    )
    .returning({ skillId: skillVersions.skillId, id: skillVersions.id });
  if (!row) return null;
  await recordSkillMarketEvent({
    skillId: row.skillId,
    actorKind: "admin",
    actorUserId: input.actorUserId,
    action: "listing.kept",
    detail: { skillVersionId: row.id },
  });
  return { skillId: row.skillId, skillVersionId: row.id, acknowledgedAt };
}

/**
 * Public skills with no `listed_at`: made public by a path other than
 * `listSkillPublicly` (the review queue's publish-and-make-public). They are
 * already visible; this gives them the date and categories browsing needs.
 */
async function listUndatedPublicSkillIds(scope: AutoListScope) {
  const rows = await db
    .select({ id: skillDefinitions.id })
    .from(skillDefinitions)
    .where(
      and(
        ne(skillDefinitions.sourceType, "builtin"),
        eq(skillDefinitions.visibility, "public"),
        isNull(skillDefinitions.listedAt),
        scope.onlySkillIds
          ? inArray(skillDefinitions.id, scope.onlySkillIds)
          : undefined,
      ),
    )
    .limit(AUTO_LIST_BATCH_SIZE);
  return rows.map((row) => row.id);
}

export async function runSkillAutoListing(scope: AutoListScope = {}): Promise<{
  listed: number;
  failed: number;
  backfilled: number;
}> {
  let listed = 0;
  let failed = 0;
  for (const skillId of await listAutoListCandidateIds(scope)) {
    try {
      const result = await listSkillPublicly({
        skillId,
        actorUserId: SKILL_AUTO_LIST_ACTOR,
      });
      if (result) listed += 1;
    } catch (error) {
      // One skill that cannot be listed must not stop the rest of the batch.
      failed += 1;
      logger.warn("Skill auto-listing failed", {
        skillId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const undated = await listUndatedPublicSkillIds(scope);
  for (const skillId of undated) {
    await prepareSkillListing(skillId);
  }
  return { listed, failed, backfilled: undated.length };
}
