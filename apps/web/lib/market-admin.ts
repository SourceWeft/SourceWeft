import type { AdminPage } from "@sourceweft/contracts";
import { HttpClient } from "@sourceweft/sdk";

import type { AdminQueueView } from "./admin-queue-query";
import { apiBaseUrl } from "./api-base-url";

const http = new HttpClient({ baseUrl: apiBaseUrl, credentials: "include" });

export type ReviewSubmission = {
  identifier: string;
  name: string;
  summary: string;
  repoUrl: string | null;
  transport: string | null;
  authType: unknown;
  submittedBy: string | null;
  flags: string[];
  createdAt: string;
};

/** One page of the flagged submissions. */
export function listMarketReviewQueue(
  view: AdminQueueView,
): Promise<AdminPage<ReviewSubmission>> {
  const query = new URLSearchParams({
    page: String(view.page),
    pageSize: String(view.pageSize),
  });
  return http.get(`/v1/market/admin/submissions?${query}`);
}

export function publishMarketSubmission(
  identifier: string,
): Promise<{ identifier: string; status: string }> {
  return http.post(
    `/v1/market/admin/submissions/${encodeURIComponent(identifier)}/publish`,
  );
}

export function rejectMarketSubmission(
  identifier: string,
): Promise<{ identifier: string; status: string }> {
  return http.post(
    `/v1/market/admin/submissions/${encodeURIComponent(identifier)}/reject`,
  );
}
