import {
  listSkillMarketAdminSkillsQuerySchema,
  type AdminPageSize,
  type SkillMarketAdminSkillSort,
  type SkillMarketAdminStandingFilter,
} from "@sourceweft/contracts";

import { changePagedView } from "./admin-list-view";

/** The yes/no filters, in the order they are shown and written. */
export const SKILL_FLAG_FILTERS = [
  "featured",
  "verified",
  "claimed",
  "flagged",
  "reported",
] as const;
export type SkillFlagFilter = (typeof SKILL_FLAG_FILTERS)[number];

/**
 * What the admin skill list is showing, and how it is written in the address bar,
 * so that reload, back and a shared link bring up the same list.
 */
export type AdminSkillsView = {
  page: number;
  pageSize: AdminPageSize;
  sort: SkillMarketAdminSkillSort;
  order: "asc" | "desc";
  /** "" when not searching. */
  query: string;
  standing?: SkillMarketAdminStandingFilter;
} & Partial<Record<SkillFlagFilter, "true" | "false">>;

export const DEFAULT_SKILLS_VIEW: AdminSkillsView = {
  page: 1,
  pageSize: 20,
  sort: "updatedAt",
  order: "desc",
  query: "",
};

/** Never throws: anything unknown or out of range becomes the default. */
export function parseSkillsView(search: URLSearchParams): AdminSkillsView {
  const { shape } = listSkillMarketAdminSkillsQuerySchema;
  // One field at a time, so a bad value does not discard the good ones. The
  // contract's own rules decide what is valid.
  const read = <T>(
    field: { safeParse: (value: unknown) => { data?: T } },
    key: string,
  ) => field.safeParse(search.get(key) ?? undefined).data;

  const standing = read(shape.standing, "standing");
  const view: AdminSkillsView = {
    page: read(shape.page, "page") ?? DEFAULT_SKILLS_VIEW.page,
    pageSize: read(shape.pageSize, "size") ?? DEFAULT_SKILLS_VIEW.pageSize,
    sort: read(shape.sort, "sort") ?? DEFAULT_SKILLS_VIEW.sort,
    order: read(shape.order, "order") ?? DEFAULT_SKILLS_VIEW.order,
    query: read(shape.q, "q") ?? DEFAULT_SKILLS_VIEW.query,
    ...(standing && { standing }),
  };
  for (const key of SKILL_FLAG_FILTERS) {
    // The contract turns these into booleans; the view keeps the written form.
    const value = search.get(key);
    if (value === "true" || value === "false") view[key] = value;
  }
  return view;
}

/** The address's query string, without "?"; defaults are left out. */
export function skillsViewSearch(view: AdminSkillsView): string {
  const search = new URLSearchParams();
  const query = view.query.trim();
  if (query) search.set("q", query);
  if (view.page !== DEFAULT_SKILLS_VIEW.page) {
    search.set("page", String(view.page));
  }
  if (view.pageSize !== DEFAULT_SKILLS_VIEW.pageSize) {
    search.set("size", String(view.pageSize));
  }
  if (view.sort !== DEFAULT_SKILLS_VIEW.sort) search.set("sort", view.sort);
  if (view.order !== DEFAULT_SKILLS_VIEW.order) {
    search.set("order", view.order);
  }
  if (view.standing) search.set("standing", view.standing);
  for (const key of SKILL_FLAG_FILTERS) {
    const value = view[key];
    if (value) search.set(key, value);
  }
  return search.toString();
}

export const changeSkillsView: (
  view: AdminSkillsView,
  change: Partial<AdminSkillsView>,
) => AdminSkillsView = changePagedView;
