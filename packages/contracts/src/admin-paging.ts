import { z } from "zod";

/** Page-number paging, as every paged admin list asks and answers. */

export const ADMIN_PAGE_SIZES = [20, 50, 100] as const;
export type AdminPageSize = (typeof ADMIN_PAGE_SIZES)[number];

/** Spread into a list's query schema. */
export const adminPageQueryShape = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce
    .number()
    .pipe(z.union([z.literal(20), z.literal(50), z.literal(100)]))
    .default(20),
};

/** The query of a list that takes nothing but its page. */
export const adminPageQuerySchema = z.object(adminPageQueryShape);
export type AdminPageQuery = z.output<typeof adminPageQuerySchema>;

/** One page of a list, as `adminPageResponseSchema` describes it. */
export type AdminPage<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};

export function adminPageResponseSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    items: z.array(item),
    /** Matches of the filters, across all pages. */
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  });
}
