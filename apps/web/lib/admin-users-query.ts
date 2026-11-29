import {
  adminUserListQuerySchema,
  type AdminUserListQuery,
  type AdminUserSort,
  type PlanFamily,
} from "@sourceweft/contracts";

/**
 * What the admin user list is showing, and how it is written in the address bar,
 * so that reload, back and a shared link bring up the same list.
 */
export type AdminUsersView = {
  page: number;
  pageSize: AdminUserListQuery["pageSize"];
  sort: AdminUserSort;
  order: "asc" | "desc";
  /** "" when not searching. */
  query: string;
  status?: "active" | "suspended";
  verified?: "true" | "false";
  plan?: PlanFamily;
};

export const DEFAULT_USERS_VIEW: AdminUsersView = {
  page: 1,
  pageSize: 20,
  sort: "createdAt",
  order: "desc",
  query: "",
};

/** Never throws: anything unknown or out of range becomes the default. */
export function parseUsersView(search: URLSearchParams): AdminUsersView {
  const { shape } = adminUserListQuerySchema;
  // One field at a time, so a bad value does not discard the good ones. The
  // contract's own rules decide what is valid.
  const read = <T>(
    field: { safeParse: (value: unknown) => { data?: T } },
    key: string,
  ) => field.safeParse(search.get(key) ?? undefined).data;

  const status = read(shape.status, "status");
  const verified = read(shape.verified, "verified");
  const plan = read(shape.plan, "plan");
  return {
    page: read(shape.page, "page") ?? DEFAULT_USERS_VIEW.page,
    pageSize: read(shape.pageSize, "size") ?? DEFAULT_USERS_VIEW.pageSize,
    sort: read(shape.sort, "sort") ?? DEFAULT_USERS_VIEW.sort,
    order: read(shape.order, "order") ?? DEFAULT_USERS_VIEW.order,
    query: read(shape.query, "q") ?? DEFAULT_USERS_VIEW.query,
    ...(status && { status }),
    ...(verified && { verified }),
    ...(plan && { plan }),
  };
}

/** The address's query string, without "?"; defaults are left out. */
export function usersViewSearch(view: AdminUsersView): string {
  const search = new URLSearchParams();
  const query = view.query.trim();
  if (query) search.set("q", query);
  if (view.page !== DEFAULT_USERS_VIEW.page) {
    search.set("page", String(view.page));
  }
  if (view.pageSize !== DEFAULT_USERS_VIEW.pageSize) {
    search.set("size", String(view.pageSize));
  }
  if (view.sort !== DEFAULT_USERS_VIEW.sort) search.set("sort", view.sort);
  if (view.order !== DEFAULT_USERS_VIEW.order) search.set("order", view.order);
  if (view.status) search.set("status", view.status);
  if (view.verified) search.set("verified", view.verified);
  if (view.plan) search.set("plan", view.plan);
  return search.toString();
}

/**
 * Applies a change; changing the value of anything but `page` returns to page 1.
 */
export function changeUsersView(
  view: AdminUsersView,
  change: Partial<AdminUsersView>,
): AdminUsersView {
  const next = { ...view, ...change };
  const unchanged = (Object.keys(change) as (keyof AdminUsersView)[]).every(
    (key) => key === "page" || next[key] === view[key],
  );
  return unchanged ? next : { ...next, page: 1 };
}
