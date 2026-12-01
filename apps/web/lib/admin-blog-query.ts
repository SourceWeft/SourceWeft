import {
  listBlogAdminPostsQuerySchema,
  type AdminPageSize,
  type BlogAdminVisibility,
} from "@sourceweft/contracts";

import { changePagedView } from "./admin-list-view";

/**
 * What the admin blog list is showing, and how it is written in the address bar,
 * so that reload, back and a shared link bring up the same list.
 */
export type AdminBlogView = {
  page: number;
  pageSize: AdminPageSize;
  /** "" when not searching. */
  query: string;
  status?: BlogAdminVisibility;
};

export const DEFAULT_BLOG_VIEW: AdminBlogView = {
  page: 1,
  pageSize: 20,
  query: "",
};

/** Never throws: anything unknown or out of range becomes the default. */
export function parseBlogView(search: URLSearchParams): AdminBlogView {
  const { shape } = listBlogAdminPostsQuerySchema;
  // One field at a time, so a bad value does not discard the good ones. The
  // contract's own rules decide what is valid.
  const read = <T>(
    field: { safeParse: (value: unknown) => { data?: T } },
    key: string,
  ) => field.safeParse(search.get(key) ?? undefined).data;

  const status = read(shape.status, "status");
  return {
    page: read(shape.page, "page") ?? DEFAULT_BLOG_VIEW.page,
    pageSize: read(shape.pageSize, "size") ?? DEFAULT_BLOG_VIEW.pageSize,
    query: read(shape.q, "q") ?? DEFAULT_BLOG_VIEW.query,
    ...(status && { status }),
  };
}

/** The address's query string, without "?"; defaults are left out. */
export function blogViewSearch(view: AdminBlogView): string {
  const search = new URLSearchParams();
  const query = view.query.trim();
  if (query) search.set("q", query);
  if (view.page !== DEFAULT_BLOG_VIEW.page) {
    search.set("page", String(view.page));
  }
  if (view.pageSize !== DEFAULT_BLOG_VIEW.pageSize) {
    search.set("size", String(view.pageSize));
  }
  if (view.status) search.set("status", view.status);
  return search.toString();
}

export const changeBlogView: (
  view: AdminBlogView,
  change: Partial<AdminBlogView>,
) => AdminBlogView = changePagedView;
