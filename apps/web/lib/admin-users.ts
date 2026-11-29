import type {
  AdminUserDetailResponse,
  AdminUserListResponse,
} from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import { apiBaseUrl } from "./api-base-url";

/**
 * The admin's registered-users screen: a page of accounts to look up, one
 * account's full record, and suspending or restoring it. Every route answers 403
 * to anyone who is not an admin.
 */
const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

const BASE = "/v1/admin/users";

/** A page of registered users, filtered by `query`, continued from `cursor`. */
export function listAdminUsers(input: { query?: string; cursor?: string }) {
  const search = new URLSearchParams();
  const query = input.query?.trim();
  if (query) search.set("query", query);
  if (input.cursor) search.set("cursor", input.cursor);
  const qs = search.toString();
  return http.get<AdminUserListResponse>(`${BASE}${qs ? `?${qs}` : ""}`);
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
