import type {
  AcknowledgeSkillVersionResponse,
  CreateSkillCollectionRequest,
  ListSkillCollectionsAdminResponse,
  RegistryVersionDetail,
  SkillCollectionAdmin,
  SkillListingQueueReason,
  SkillMarketStanding,
  SkillVersionChangelog,
  UpdateSkillCollectionRequest,
} from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import type { AdminCollectionsView } from "./admin-collections-query";
import { apiBaseUrl } from "./api-base-url";

/**
 * Market-admin calls for community skills: the flagged review queue and a
 * skill's standing on the public market. Same allowlist as `market-admin.ts`;
 * everyone else gets 403 from every route here.
 */
const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

const ADMIN_BASE = "/v1/skills/registry/admin";

export type SkillReviewSubmission = {
  slug: string;
  skillId: string;
  skillVersionId: string;
  displayName: string;
  description: string;
  submittedBy: string | null;
  // The submitter's name, when the account has one; `submittedBy` otherwise.
  submittedByName?: string | null;
  capability: "prompt-only" | "executable" | null;
  license: string | null;
  sourceUrl: string | null;
  flags: string[];
  createdAt: string;
  ingestion: Record<string, unknown> | null;
};

export type { SkillMarketStanding };

function skillPath(skillId: string) {
  return `${ADMIN_BASE}/skills/${encodeURIComponent(skillId)}`;
}

function submissionPath(versionId: string) {
  return `${ADMIN_BASE}/submissions/${encodeURIComponent(versionId)}`;
}

/** The routes reject unknown keys and an empty `reason` is just noise. */
export function reviewDecisionBody(reason?: string): { reason?: string } {
  const trimmed = reason?.trim();
  return trimmed ? { reason: trimmed.slice(0, 1000) } : {};
}

/**
 * One page of the review queue, newest first. `cursor` is the `nextCursor` of
 * the page before; `total` counts the whole queue. Both are absent from an
 * older API, which answered with everything at once.
 */
export function listSkillReviewQueue(cursor?: string): Promise<{
  items: SkillReviewSubmission[];
  nextCursor?: string | null;
  total?: number;
}> {
  return http.get(
    cursor
      ? `${ADMIN_BASE}/submissions?cursor=${encodeURIComponent(cursor)}`
      : `${ADMIN_BASE}/submissions`,
  );
}

/**
 * A skill waiting for a listing decision: published with an advisory flag and
 * not public yet, or public already with a new version that adds flags or
 * scripts (`reason`). `reason`, `visibility` and `changes` are absent from an
 * older API, which only had the first kind.
 */
export type SkillListingQueueEntry = Omit<
  SkillReviewSubmission,
  "ingestion"
> & {
  reason?: SkillListingQueueReason;
  visibility?: "public" | "restricted";
  changes?: SkillVersionChangelog | null;
};

export type { SkillCollectionAdmin, SkillListingQueueReason };

export function listSkillListingQueue(): Promise<{
  items: SkillListingQueueEntry[];
}> {
  return http.get(`${ADMIN_BASE}/listing-queue`);
}

export function publishSkillSubmission(versionId: string, reason?: string) {
  return http.post<unknown>(
    `${submissionPath(versionId)}/publish`,
    reviewDecisionBody(reason),
  );
}

export function rejectSkillSubmission(versionId: string, reason?: string) {
  return http.post<unknown>(
    `${submissionPath(versionId)}/reject`,
    reviewDecisionBody(reason),
  );
}

/** A version as an admin sees it — SKILL.md text included, whatever its state. */
export function getSkillReviewVersion(skillId: string, versionId: string) {
  return http.get<RegistryVersionDetail>(
    `${skillPath(skillId)}/versions/${encodeURIComponent(versionId)}`,
  );
}

export function getSkillMarketStanding(skillId: string) {
  return http.get<SkillMarketStanding>(`${skillPath(skillId)}/market`);
}

export function listSkillPublicly(skillId: string) {
  return http.post<SkillMarketStanding>(`${skillPath(skillId)}/list`, {});
}

export function delistSkill(skillId: string) {
  return http.post<SkillMarketStanding>(`${skillPath(skillId)}/delist`, {});
}

export function setSkillVerified(skillId: string, verified: boolean) {
  return http.put<SkillMarketStanding>(`${skillPath(skillId)}/verified`, {
    verified,
  });
}

/** Makes featured an admin's choice, which later imports leave alone. */
export function setSkillFeatured(skillId: string, featured: boolean) {
  return http.put<SkillMarketStanding>(`${skillPath(skillId)}/featured`, {
    featured,
  });
}

/** Keeps a public skill whose new version is in the listing queue. */
export function acknowledgeSkillVersion(versionId: string) {
  return http.post<AcknowledgeSkillVersionResponse>(
    `${ADMIN_BASE}/listing-queue/${encodeURIComponent(versionId)}/acknowledge`,
    {},
  );
}

function collectionPath(id: string) {
  return `${ADMIN_BASE}/collections/${encodeURIComponent(id)}`;
}

/** One page of the collections, by position. */
export function listSkillCollections(view: AdminCollectionsView) {
  const search = new URLSearchParams({
    page: String(view.page),
    pageSize: String(view.pageSize),
  });
  return http.get<ListSkillCollectionsAdminResponse>(
    `${ADMIN_BASE}/collections?${search}`,
  );
}

export function createSkillCollection(input: CreateSkillCollectionRequest) {
  return http.post<SkillCollectionAdmin>(`${ADMIN_BASE}/collections`, input);
}

export function updateSkillCollection(
  id: string,
  input: UpdateSkillCollectionRequest,
) {
  return http.patch<SkillCollectionAdmin>(collectionPath(id), input);
}

/** The collection's skills, in order, by slug; replaces what was there. */
export function setSkillCollectionItems(id: string, slugs: string[]) {
  return http.put<SkillCollectionAdmin>(`${collectionPath(id)}/items`, {
    slugs,
  });
}

export function deleteSkillCollection(id: string) {
  return http.delete<{ deleted: boolean }>(collectionPath(id));
}

export function setSkillCategories(skillId: string, categorySlugs: string[]) {
  return http.put<SkillMarketStanding>(`${skillPath(skillId)}/categories`, {
    categorySlugs,
  });
}

/** 403 (not an admin) and 404 (no such market skill): no panel, no noise. */
export function isSkillMarketAdminUnavailable(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403 || status === 404;
}
