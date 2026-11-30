import type {
  ListRecentSkillMarketEventsResponse,
  ListSkillMarketAdminSkillsResponse,
  ListSkillMarketEventsResponse,
  ReinferSkillCategoriesResponse,
  RestoreSkillRepoToMarketResponse,
  SkillMarketAdminMeResponse,
  SkillMarketStanding,
} from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import { SKILL_FLAG_FILTERS, type AdminSkillsView } from "./admin-skills-query";
import { apiBaseUrl } from "./api-base-url";

/**
 * The market admin's audit trail and all-skills list (skill-marketplace-plan
 * §17.1), the "am I a market admin" check, and an author restoring a
 * repository they removed. Every `/admin` route but `me` answers 403 to
 * anyone who is not a market admin.
 */
const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

const ADMIN_BASE = "/v1/skills/registry/admin";

function skillPath(skillId: string) {
  return `${ADMIN_BASE}/skills/${encodeURIComponent(skillId)}`;
}

/** Whether to show market admin entry points; grants nothing by itself. */
export function getSkillMarketAdminMe() {
  return http.get<SkillMarketAdminMeResponse>(`${ADMIN_BASE}/me`);
}

/** One page of the community skills matching the view's search and filters. */
export function listSkillMarketAdminSkills(view: AdminSkillsView) {
  const search = new URLSearchParams({
    page: String(view.page),
    pageSize: String(view.pageSize),
    sort: view.sort,
    order: view.order,
  });
  const query = view.query.trim();
  if (query) search.set("q", query);
  if (view.standing) search.set("standing", view.standing);
  for (const key of SKILL_FLAG_FILTERS) {
    const value = view[key];
    if (value) search.set(key, value);
  }
  return http.get<ListSkillMarketAdminSkillsResponse>(
    `${ADMIN_BASE}/skills?${search}`,
  );
}

/** One page of every market event, newest first. */
export function listSkillMarketEvents(page: {
  page: number;
  pageSize: number;
}) {
  const search = new URLSearchParams({
    page: String(page.page),
    pageSize: String(page.pageSize),
  });
  return http.get<ListRecentSkillMarketEventsResponse>(
    `${ADMIN_BASE}/events?${search}`,
  );
}

/** One skill's history, its repository's claim events included. */
export function listSkillEvents(skillId: string, limit?: number) {
  return http.get<ListSkillMarketEventsResponse>(
    `${skillPath(skillId)}/events${limit ? `?limit=${limit}` : ""}`,
  );
}

/** One skill's categories from its text again, even an admin's pick. */
export function reinferSkillCategories(skillId: string) {
  return http.post<SkillMarketStanding>(
    `${skillPath(skillId)}/reinfer-categories`,
    {},
  );
}

/** Every inferred skill's categories again; an admin's pick is left alone. */
export function reinferAllSkillCategories() {
  return http.post<ReinferSkillCategoriesResponse>(
    `${ADMIN_BASE}/reinfer-categories`,
    {},
  );
}

/** The author undoes "remove from SourceWeft" for a claimed repository. */
export function restoreClaimedRepoToMarket(
  workspaceId: string,
  claimId: string,
) {
  return http.post<RestoreSkillRepoToMarketResponse>(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/skills/claims/${encodeURIComponent(claimId)}/restore-to-market`,
    {},
  );
}

/** The HTTP status behind a failed call, when there was one. */
export function errorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

export function errorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? message : fallback;
}
