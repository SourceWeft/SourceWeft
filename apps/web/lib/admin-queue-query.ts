import {
  adminPageQuerySchema,
  listSkillReportsRequestSchema,
  type AdminPageSize,
  type SkillReportStatus,
} from "@sourceweft/contracts";

import { changePagedView } from "./admin-list-view";

/**
 * Which page of the admin's queues is shown, and how it is written in the
 * address bar, so that reload, back and a shared link bring up the same page.
 * Parsing never throws: anything unknown or out of range becomes the default.
 */
export type AdminQueueView = {
  page: number;
  pageSize: AdminPageSize;
};

export const DEFAULT_QUEUE_VIEW: AdminQueueView = { page: 1, pageSize: 20 };

/** The skill review page shows two queues, each with a page of its own. */
export type SkillReviewView = AdminQueueView & {
  listingPage: number;
  listingSize: AdminPageSize;
};

export const DEFAULT_SKILL_REVIEW_VIEW: SkillReviewView = {
  ...DEFAULT_QUEUE_VIEW,
  listingPage: 1,
  listingSize: 20,
};

export type SkillReportsView = AdminQueueView & { status: SkillReportStatus };

export const DEFAULT_SKILL_REPORTS_VIEW: SkillReportsView = {
  ...DEFAULT_QUEUE_VIEW,
  status: "open",
};

/** One page and its size, read from the address under the names given. */
function parsePage(search: URLSearchParams, pageKey: string, sizeKey: string) {
  const { shape } = adminPageQuerySchema;
  return {
    page:
      shape.page.safeParse(search.get(pageKey) ?? undefined).data ??
      DEFAULT_QUEUE_VIEW.page,
    pageSize:
      shape.pageSize.safeParse(search.get(sizeKey) ?? undefined).data ??
      DEFAULT_QUEUE_VIEW.pageSize,
  };
}

/** The query string of a view, without "?"; defaults are left out. */
function toSearch<View extends object>(
  view: View,
  defaults: View,
  /** The name of each field in the address, in the order written. */
  keys: Record<keyof View, string>,
): string {
  const search = new URLSearchParams();
  for (const field of Object.keys(keys) as (keyof View)[]) {
    if (view[field] !== defaults[field]) {
      search.set(keys[field], String(view[field]));
    }
  }
  return search.toString();
}

export function parseQueueView(search: URLSearchParams): AdminQueueView {
  return parsePage(search, "page", "size");
}

export function queueViewSearch(view: AdminQueueView): string {
  return toSearch(view, DEFAULT_QUEUE_VIEW, {
    page: "page",
    pageSize: "size",
  });
}

export const changeQueueView: (
  view: AdminQueueView,
  change: Partial<AdminQueueView>,
) => AdminQueueView = changePagedView;

export function parseSkillReviewView(search: URLSearchParams): SkillReviewView {
  const listing = parsePage(search, "listingPage", "listingSize");
  return {
    ...parseQueueView(search),
    listingPage: listing.page,
    listingSize: listing.pageSize,
  };
}

export function skillReviewViewSearch(view: SkillReviewView): string {
  return toSearch(view, DEFAULT_SKILL_REVIEW_VIEW, {
    page: "page",
    pageSize: "size",
    listingPage: "listingPage",
    listingSize: "listingSize",
  });
}

/** A new size returns its own list to page 1; the other list stays put. */
export function changeSkillReviewView(
  view: SkillReviewView,
  change: Partial<SkillReviewView>,
): SkillReviewView {
  const next = { ...view, ...change };
  if (next.pageSize !== view.pageSize) next.page = 1;
  if (next.listingSize !== view.listingSize) next.listingPage = 1;
  return next;
}

export function parseSkillReportsView(
  search: URLSearchParams,
): SkillReportsView {
  return {
    ...parseQueueView(search),
    status:
      listSkillReportsRequestSchema.shape.status.safeParse(
        search.get("status") ?? undefined,
      ).data ?? DEFAULT_SKILL_REPORTS_VIEW.status,
  };
}

export function skillReportsViewSearch(view: SkillReportsView): string {
  return toSearch(view, DEFAULT_SKILL_REPORTS_VIEW, {
    page: "page",
    pageSize: "size",
    status: "status",
  });
}

export const changeSkillReportsView: (
  view: SkillReportsView,
  change: Partial<SkillReportsView>,
) => SkillReportsView = changePagedView;
