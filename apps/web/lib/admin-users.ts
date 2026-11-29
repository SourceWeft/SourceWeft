import type {
  AdminUserDetailResponse,
  AdminUserListResponse,
} from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import type { AdminUsersView } from "./admin-users-query";
import { apiBaseUrl } from "./api-base-url";

/**
 * The admin's registered-users screen: a page of accounts to look up, one
 * account's full record, and suspending or restoring it. Every route answers 403
 * to anyone who is not an admin.
 */
const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

const BASE = "/v1/admin/users";

/** One page of the registered users matching the view's search and filters. */
export function listAdminUsers(view: AdminUsersView) {
  const search = new URLSearchParams({
    page: String(view.page),
    pageSize: String(view.pageSize),
    sort: view.sort,
    order: view.order,
  });
  const query = view.query.trim();
  if (query) search.set("query", query);
  if (view.status) search.set("status", view.status);
  if (view.verified) search.set("verified", view.verified);
  if (view.plan) search.set("plan", view.plan);
  return http.get<AdminUserListResponse>(`${BASE}?${search}`);
}

/** One registered user's full record. */
export function getAdminUser(userId: string) {
  return http.get<AdminUserDetailResponse>(
    `${BASE}/${encodeURIComponent(userId)}`,
  );
}

const suspensionPath = (userId: string) =>
  `${BASE}/${encodeURIComponent(userId)}/suspension`;

/** Suspend an account; answers with its record afterwards. */
export function suspendAdminUser(userId: string, reason: string) {
  return http.post<AdminUserDetailResponse>(suspensionPath(userId), { reason });
}

/** Restore a suspended account; answers with its record afterwards. */
export function unsuspendAdminUser(userId: string, reason?: string) {
  return http.delete<AdminUserDetailResponse>(
    suspensionPath(userId),
    reason ? { reason } : undefined,
  );
}
