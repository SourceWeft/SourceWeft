import {
  listSkillCollectionsAdminQuerySchema,
  type AdminPageSize,
} from "@sourceweft/contracts";

import { changePagedView } from "./admin-list-view";

/**
 * Which page of the admin's collections is shown, and how it is written in the
 * address bar, so that reload, back and a shared link bring up the same page.
 */
export type AdminCollectionsView = {
  page: number;
  pageSize: AdminPageSize;
};

export const DEFAULT_COLLECTIONS_VIEW: AdminCollectionsView = {
  page: 1,
  pageSize: 20,
};

/** Never throws: anything unknown or out of range becomes the default. */
export function parseCollectionsView(
  search: URLSearchParams,
): AdminCollectionsView {
  const { shape } = listSkillCollectionsAdminQuerySchema;
  return {
    page:
      shape.page.safeParse(search.get("page") ?? undefined).data ??
      DEFAULT_COLLECTIONS_VIEW.page,
    pageSize:
      shape.pageSize.safeParse(search.get("size") ?? undefined).data ??
      DEFAULT_COLLECTIONS_VIEW.pageSize,
  };
}

/** The address's query string, without "?"; defaults are left out. */
export function collectionsViewSearch(view: AdminCollectionsView): string {
  const search = new URLSearchParams();
  if (view.page !== DEFAULT_COLLECTIONS_VIEW.page) {
    search.set("page", String(view.page));
  }
  if (view.pageSize !== DEFAULT_COLLECTIONS_VIEW.pageSize) {
    search.set("size", String(view.pageSize));
  }
  return search.toString();
}

export const changeCollectionsView: (
  view: AdminCollectionsView,
  change: Partial<AdminCollectionsView>,
) => AdminCollectionsView = changePagedView;
