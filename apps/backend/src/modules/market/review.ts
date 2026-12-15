import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AdminPage, AdminPageQuery } from "@sourceweft/contracts";
import { db, mcpServers, mcpServerVersions } from "@sourceweft/db";

export type ReviewQueueEntry = {
  identifier: string;
  name: string;
  summary: string;
  repoUrl: string | null;
  transport: unknown;
  authType: unknown;
  submittedBy: string | null;
  flags: string[];
  createdAt: string;
};

function readScan(provenance: Record<string, unknown> | null | undefined) {
  const scan = provenance?.scan as { flags?: unknown } | undefined;
  const flags = Array.isArray(scan?.flags)
    ? scan.flags.filter((flag): flag is string => typeof flag === "string")
    : [];
  const submittedBy =
    typeof provenance?.submittedBy === "string" ? provenance.submittedBy : null;
  return { flags, submittedBy };
}

/** How many submissions are waiting in the review queue. */
export async function countReviewQueue(): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(mcpServers)
    .where(eq(mcpServers.status, "reviewing"));
  return row?.total ?? 0;
}

/**
 * One page of the submissions awaiting human review (auto-triaged as flagged),
 * newest first and then by id. Clean submissions publish without ever entering
 * this queue.
 */
export async function listReviewQueue({
  page,
  pageSize,
}: AdminPageQuery): Promise<AdminPage<ReviewQueueEntry>> {
  const [total, items] = await Promise.all([
    countReviewQueue(),
    db
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.status, "reviewing"))
      // Ends on the id, so a submission is on one page only.
      .orderBy(desc(mcpServers.createdAt), desc(mcpServers.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  if (items.length === 0) {
    return { items: [], total, page, pageSize };
  }

  const versions = await db
    .select()
    .from(mcpServerVersions)
    .where(
      inArray(
        mcpServerVersions.serverId,
        items.map((item) => item.id),
      ),
    );
  const provenanceByItem = new Map<string, Record<string, unknown>>();
  for (const version of versions) {
    if (!provenanceByItem.has(version.serverId)) {
      provenanceByItem.set(version.serverId, version.provenanceJson ?? {});
    }
  }

  const meta = (value: Record<string, unknown> | null) => value ?? {};
  const entries = items.map((item) => {
    const metadata = meta(item.metadataJson);
    const { flags, submittedBy } = readScan(provenanceByItem.get(item.id));
    return {
      identifier: item.identifier,
      name: item.name,
      summary: item.summary,
      repoUrl: item.repoUrl,
      transport: metadata.transport ?? null,
      authType: metadata.requiresAuth ?? null,
      submittedBy,
      flags,
      createdAt: item.createdAt.toISOString(),
    };
  });
  return { items: entries, total, page, pageSize };
}

/**
 * Approve (publish) or reject (archive) a submission. Only acts on items that
 * are actually in review, so publish/reject can't clobber a federated entry.
 */
export async function setSubmissionStatus(
  identifier: string,
  status: "published" | "archived",
): Promise<{ identifier: string; status: string } | null> {
  const [item] = await db
    .select()
    .from(mcpServers)
    .where(
      and(
        eq(mcpServers.identifier, identifier),
        eq(mcpServers.status, "reviewing"),
      ),
    )
    .limit(1);
  if (!item) {
    return null;
  }

  const now = new Date();
  const publishedAt = status === "published" ? now : null;
  await db
    .update(mcpServers)
    .set({ status, publishedAt, updatedAt: now })
    .where(eq(mcpServers.id, item.id));
  // Only the version(s) actually sitting in review move with the decision. A
  // blanket item-wide update would republish previously REJECTED (archived)
  // versions on approve — serving an admin-rejected manifest again — and
  // archive previously approved clean versions on reject.
  await db
    .update(mcpServerVersions)
    .set({ status, publishedAt })
    .where(
      and(
        eq(mcpServerVersions.serverId, item.id),
        eq(mcpServerVersions.status, "reviewing"),
      ),
    );

  return { identifier, status };
}
