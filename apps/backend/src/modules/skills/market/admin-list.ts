import {
  and,
  asc,
  count,
  desc,
  eq,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type {
  ListSkillMarketAdminSkillsInput,
  ListSkillMarketAdminSkillsResponse,
  SkillMarketAdminSkillSort,
  SkillMarketAdminStandingFilter,
} from "@sourceweft/contracts";
import { db, skillDefinitions } from "@sourceweft/db";

/**
 * Every community skill, for the market admin's "all skills" screen — not only
 * the ones a queue is waiting on. A page at a time with the total; newest
 * change first by default, so a skill an admin just acted on comes to the top.
 */

// Written with explicit table names: in a single-table select Drizzle leaves
// the outer table's columns unqualified, and inside a correlated subquery an
// unqualified `id` would bind to the inner table.
const flagCount = sql<number>`coalesce((
  select jsonb_array_length(coalesce(v.manifest_json->'registry'->'scan'->'flags', '[]'::jsonb))
  from skill_versions v
  where v.skill_id = "skill_definitions"."id" and v.is_current = true
  limit 1
), 0)`;

const openReportCount = sql<number>`(
  select count(*) from skill_reports r
  where r.skill_id = "skill_definitions"."id" and r.status = 'open'
)`;

function standingFilter(standing: SkillMarketAdminStandingFilter): SQL {
  switch (standing) {
    case "public":
      return eq(skillDefinitions.visibility, "public");
    case "restricted":
      return and(
        eq(skillDefinitions.visibility, "restricted"),
        eq(skillDefinitions.listingHold, false),
      )!;
    case "held":
      return eq(skillDefinitions.listingHoldBy, "admin");
    case "owner_held":
      return eq(skillDefinitions.listingHoldBy, "owner");
  }
}

const yesNo = (value: boolean | undefined, yes: SQL, no: SQL) =>
  value === undefined ? undefined : value ? yes : no;

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

const SORT_COLUMNS: Record<SkillMarketAdminSkillSort, SQL> = {
  updatedAt: sql`${skillDefinitions.updatedAt}`,
  name: sql`lower(${skillDefinitions.displayName})`,
  installs: sql`${skillDefinitions.installCount}`,
  rating: sql`${skillDefinitions.ratingAvg}`,
};

/** The chosen column, then `id`, so a row is on one page only. */
function orderBy(
  sort: SkillMarketAdminSkillSort,
  order: "asc" | "desc",
): SQL[] {
  const direction = order === "asc" ? asc : desc;
  const column = direction(SORT_COLUMNS[sort]);
  return [
    // Unrated skills come last whichever way ratings are sorted.
    sort === "rating" ? sql`${column} nulls last` : column,
    direction(skillDefinitions.id),
  ];
}

export async function listSkillMarketAdminSkills(
  input: ListSkillMarketAdminSkillsInput,
): Promise<ListSkillMarketAdminSkillsResponse> {
  const { page, pageSize } = input;
  const q = input.q?.trim();
  const pattern = q ? `%${escapeLike(q.toLowerCase())}%` : null;
  const where = and(
    eq(skillDefinitions.sourceType, "registry_github"),
    eq(skillDefinitions.status, "active"),
    pattern
      ? or(
          sql`lower(${skillDefinitions.slug}) like ${pattern}`,
          sql`lower(${skillDefinitions.displayName}) like ${pattern}`,
          sql`(${skillDefinitions.repoOwner} || '/' || ${skillDefinitions.repoName}) like ${pattern}`,
        )
      : undefined,
    input.standing ? standingFilter(input.standing) : undefined,
    yesNo(
      input.featured,
      eq(skillDefinitions.featured, true),
      eq(skillDefinitions.featured, false),
    ),
    yesNo(
      input.verified,
      eq(skillDefinitions.verified, true),
      eq(skillDefinitions.verified, false),
    ),
    yesNo(
      input.claimed,
      isNotNull(skillDefinitions.claimedAt),
      isNull(skillDefinitions.claimedAt),
    ),
    yesNo(input.flagged, sql`${flagCount} > 0`, sql`${flagCount} = 0`),
    yesNo(
      input.reported,
      sql`${openReportCount} > 0`,
      sql`${openReportCount} = 0`,
    ),
  );

  const [counted, rows] = await Promise.all([
    db.select({ total: count() }).from(skillDefinitions).where(where),
    db
      .select({
        id: skillDefinitions.id,
        slug: skillDefinitions.slug,
        displayName: skillDefinitions.displayName,
        repoOwner: skillDefinitions.repoOwner,
        repoName: skillDefinitions.repoName,
        visibility: skillDefinitions.visibility,
        listingHold: skillDefinitions.listingHold,
        listingHoldBy: skillDefinitions.listingHoldBy,
        featured: skillDefinitions.featured,
        verified: skillDefinitions.verified,
        claimedAt: skillDefinitions.claimedAt,
        installCount: skillDefinitions.installCount,
        ratingAvg: skillDefinitions.ratingAvg,
        ratingCount: skillDefinitions.ratingCount,
        updatedAt: skillDefinitions.updatedAt,
        flagCount: flagCount.mapWith(Number),
        openReportCount: openReportCount.mapWith(Number),
      })
      .from(skillDefinitions)
      .where(where)
      .orderBy(...orderBy(input.sort, input.order))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      displayName: row.displayName,
      repo:
        row.repoOwner && row.repoName
          ? `${row.repoOwner}/${row.repoName}`
          : null,
      // The registry only ever holds these two (`skill_definitions_scope_check`).
      visibility: row.visibility === "public" ? "public" : "restricted",
      listingHold: row.listingHold,
      listingHoldBy: row.listingHoldBy,
      featured: row.featured,
      verified: row.verified,
      claimed: row.claimedAt !== null,
      flagCount: row.flagCount,
      openReportCount: row.openReportCount,
      installCount: row.installCount,
      ratingAvg: row.ratingAvg,
      ratingCount: row.ratingCount,
      updatedAt: row.updatedAt.toISOString(),
    })),
    total: counted[0]?.total ?? 0,
    page,
    pageSize,
  };
}
