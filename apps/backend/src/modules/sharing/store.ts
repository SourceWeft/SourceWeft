import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { artifacts, db, shareLinks, userSuspensions } from "@sourceweft/db";
import type { ShareAccessLevel, ShareTargetType } from "@sourceweft/contracts";
import { generateShareToken } from "./token";

export type ShareLinkRow = typeof shareLinks.$inferSelect;

/**
 * Holds for every link except a suspended creator's (Issue #783). The public
 * reads apply it and the share row is left as it is, so lifting the suspension
 * brings the link back unchanged.
 */
const creatorNotSuspended = sql`not exists (select 1 from ${userSuspensions} where ${userSuspensions.userId} = ${shareLinks.createdBy})`;

/**
 * Thrown by {@link createShareLink} when the target already has a live share
 * whose creator is suspended (Issue #783): the public link 404s for everyone,
 * so re-sharing must not hand that dead row back as a success. The row is left
 * untouched — reading and revoking it still work, and after restore the link
 * comes back unchanged.
 */
export class ShareCreatorSuspendedError extends Error {
  constructor() {
    super(
      "This link was created by a suspended account. Remove it and share again.",
    );
    this.name = "ShareCreatorSuspendedError";
  }
}

/**
 * Whether a share link's creator is currently suspended (Issue #783). A link
 * with no recorded creator belongs to nobody who can be suspended.
 */
export async function isShareCreatorSuspended(
  createdBy: string | null,
): Promise<boolean> {
  if (!createdBy) return false;
  const [row] = await db
    .select({ userId: userSuspensions.userId })
    .from(userSuspensions)
    .where(eq(userSuspensions.userId, createdBy))
    .limit(1);
  return Boolean(row);
}

/** The single live (non-revoked) share for a target, if any. */
export async function findActiveShareByTarget(input: {
  targetType: ShareTargetType;
  targetId: string;
}) {
  const [row] = await db
    .select()
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.targetType, input.targetType),
        eq(shareLinks.targetId, input.targetId),
        isNull(shareLinks.revokedAt),
      ),
    )
    .limit(1);

  return row ?? null;
}

/**
 * The subset of the given artifact ids that currently have a live, public share
 * link (non-revoked, unexpired, `is_public`, creator not suspended), each mapped
 * to that link's token.
 * Backs the "Public" badge in the artifacts hub and the artifact cards of a
 * shared chat, resolved in one batched query rather than a per-artifact
 * lookup. The partial unique index allows one live share per target, so each
 * id maps to a single token. Empty input short-circuits to avoid an `IN ()`
 * no-op query.
 */
export async function findPubliclySharedArtifactIds(
  artifactIds: string[],
): Promise<Map<string, string>> {
  if (artifactIds.length === 0) {
    return new Map();
  }

  const rows = await db
    .select({ targetId: shareLinks.targetId, token: shareLinks.token })
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.targetType, "artifact"),
        inArray(shareLinks.targetId, artifactIds),
        eq(shareLinks.isPublic, true),
        isNull(shareLinks.revokedAt),
        sql`(${shareLinks.expiresAt} is null or ${shareLinks.expiresAt} > now())`,
        creatorNotSuspended,
      ),
    );

  return new Map(rows.map((row) => [row.targetId, row.token]));
}

/**
 * A live share resolved by its public token — the read path for `/s/:token`.
 * Returns null when the token is unknown, revoked, expired, or its creator is
 * suspended, so callers never have to special-case those separately from "not
 * found".
 */
export async function findLiveShareByToken(token: string) {
  const [row] = await db
    .select()
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.token, token),
        isNull(shareLinks.revokedAt),
        sql`(${shareLinks.expiresAt} is null or ${shareLinks.expiresAt} > now())`,
        creatorNotSuspended,
      ),
    )
    .limit(1);

  return row ?? null;
}

/**
 * Creates a live share, or returns the existing one for the target. The partial
 * unique index (one live share per target) is the backstop: on a race the
 * insert conflicts and we fall back to the existing row.
 */
export async function createShareLink(input: {
  teamId: string;
  workspaceId: string;
  targetType: ShareTargetType;
  targetId: string;
  accessLevel: ShareAccessLevel;
  isPublic: boolean;
  noindex: boolean;
  expiresAt: Date | null;
  createdBy: string;
}): Promise<ShareLinkRow> {
  const existing = await findActiveShareByTarget(input);
  if (existing) {
    // Re-sharing a target whose live link was created by a since-suspended
    // account must fail, not silently return the dead row (Issue #783).
    if (await isShareCreatorSuspended(existing.createdBy)) {
      throw new ShareCreatorSuspendedError();
    }
    return existing;
  }

  const [row] = await db
    .insert(shareLinks)
    .values({
      id: randomUUID(),
      teamId: input.teamId,
      workspaceId: input.workspaceId,
      targetType: input.targetType,
      targetId: input.targetId,
      accessLevel: input.accessLevel,
      isPublic: input.isPublic,
      noindex: input.noindex,
      token: generateShareToken(),
      expiresAt: input.expiresAt,
      createdBy: input.createdBy,
    })
    // No target needed: the only unique constraint an insert can hit here is
    // the partial "one live share per target" index, and on that race we fall
    // back to the row the winner created.
    .onConflictDoNothing()
    .returning();

  return row ?? (await findActiveShareByTarget(input))!;
}

export async function updateShareLink(input: {
  targetType: ShareTargetType;
  targetId: string;
  noindex?: boolean;
  expiresAt?: Date | null;
  publicRecordCollections?: readonly string[];
}) {
  const set: Partial<ShareLinkRow> = {};
  if (input.publicRecordCollections !== undefined) {
    set.publicRecordCollections = [...input.publicRecordCollections];
  }
  if (input.noindex !== undefined) {
    set.noindex = input.noindex;
  }
  if (input.expiresAt !== undefined) {
    set.expiresAt = input.expiresAt;
  }
  if (Object.keys(set).length === 0) {
    return findActiveShareByTarget(input);
  }

  const [row] = await db
    .update(shareLinks)
    .set(set)
    .where(
      and(
        eq(shareLinks.targetType, input.targetType),
        eq(shareLinks.targetId, input.targetId),
        isNull(shareLinks.revokedAt),
      ),
    )
    .returning();

  return row ?? null;
}

export async function revokeShareLink(input: {
  targetType: ShareTargetType;
  targetId: string;
}) {
  const rows = await db
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(shareLinks.targetType, input.targetType),
        eq(shareLinks.targetId, input.targetId),
        isNull(shareLinks.revokedAt),
      ),
    )
    .returning({ id: shareLinks.id });

  return rows.length > 0;
}

/**
 * Revokes every live artifact share belonging to one thread, returning the
 * affected artifact ids. Backs the private-flip revoke: exposure was granted
 * while the artifacts were workspace-visible, and the flip withdraws it — a
 * later flip back must not silently re-arm the old tokens.
 */
export async function revokeShareLinksForThreadArtifacts(
  input: {
    teamId: string;
    workspaceId: string;
    threadId: string;
  },
  executor: Pick<typeof db, "update" | "select"> = db,
): Promise<string[]> {
  const rows = await executor
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(shareLinks.teamId, input.teamId),
        eq(shareLinks.targetType, "artifact"),
        isNull(shareLinks.revokedAt),
        inArray(
          shareLinks.targetId,
          executor
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(
              and(
                eq(artifacts.teamId, input.teamId),
                eq(artifacts.workspaceId, input.workspaceId),
                eq(artifacts.threadId, input.threadId),
              ),
            ),
        ),
      ),
    )
    .returning({ targetId: shareLinks.targetId });

  return rows.map((row) => row.targetId);
}

/**
 * Records a public view. Best-effort and non-blocking for the caller: a bumped
 * counter must never delay or fail serving the shared page.
 */
export async function incrementShareViewCount(token: string) {
  await db
    .update(shareLinks)
    .set({ viewCount: sql`${shareLinks.viewCount} + 1` })
    .where(eq(shareLinks.token, token));
}
