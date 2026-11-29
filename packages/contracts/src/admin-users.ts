import { z } from "zod";
import { planFamilySchema } from "./billing";

/**
 * GET /v1/admin/users — registered users, for an admin to look up. Read only,
 * admins only (403 otherwise). Times are ISO strings.
 */

const credits = z.number().int().nonnegative();

export const adminUserSummarySchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  username: z.string().nullable(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
  isAdmin: z.boolean(),
  suspended: z.boolean(),
});
export type AdminUserSummary = z.infer<typeof adminUserSummarySchema>;

export const ADMIN_USER_PAGE_SIZES = [20, 50, 100] as const;

export const adminUserSortSchema = z.enum(["createdAt", "email", "lastSeenAt"]);
export type AdminUserSort = z.infer<typeof adminUserSortSchema>;

export const adminUserListItemSchema = adminUserSummarySchema.extend({
  /** Null when the user has no session. */
  lastSeenAt: z.string().nullable(),
});
export type AdminUserListItem = z.infer<typeof adminUserListItemSchema>;

export const adminUserListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce
    .number()
    .pipe(z.union([z.literal(20), z.literal(50), z.literal(100)]))
    .default(20),
  sort: adminUserSortSchema.default("createdAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
  query: z.string().trim().max(200).optional(),
  status: z.enum(["active", "suspended"]).optional(),
  verified: z.enum(["true", "false"]).optional(),
  /** The user's highest plan; a user with no billing account counts as free. */
  plan: planFamilySchema.optional(),
});
export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;

export const adminUserListResponseSchema = z.object({
  items: z.array(adminUserListItemSchema),
  /** Users matching the filters, across all pages. */
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  /** False when the deployment has no billing; the plan filter is then unusable. */
  billingAvailable: z.boolean(),
});
export type AdminUserListResponse = z.infer<typeof adminUserListResponseSchema>;

export const adminUserTeamSchema = z.object({
  teamId: z.string(),
  name: z.string(),
  kind: z.enum(["personal", "team"]),
  role: z.string(),
});
export type AdminUserTeam = z.infer<typeof adminUserTeamSchema>;

export const adminUserBillingAccountSchema = z.object({
  teamId: z.string(),
  planFamily: planFamilySchema,
  cycleSource: z.string(),
  cycleEndAt: z.string(),
  monthlyCreditsBalance: credits,
  addOnCreditsBalance: credits,
  creditsReserved: credits,
  creditsConsumedThisCycle: credits,
});
export type AdminUserBillingAccount = z.infer<
  typeof adminUserBillingAccountSchema
>;

export const adminUserLedgerEntrySchema = z.object({
  id: z.string(),
  teamId: z.string(),
  eventType: z.string(),
  unitType: z.string(),
  delta: z.number().int(),
  balanceAfter: z.number().int(),
  feature: z.string(),
  createdAt: z.string(),
});
export type AdminUserLedgerEntry = z.infer<typeof adminUserLedgerEntrySchema>;

export const adminUserSuspensionSchema = z.object({
  reason: z.string(),
  /** User id of the admin who suspended the account. */
  suspendedBy: z.string(),
  createdAt: z.string(),
});
export type AdminUserSuspension = z.infer<typeof adminUserSuspensionSchema>;

export const adminSuspendUserBodySchema = z.object({
  reason: z.string().trim().min(1).max(500),
});
export type AdminSuspendUserBody = z.infer<typeof adminSuspendUserBodySchema>;

export const adminUnsuspendUserBodySchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type AdminUnsuspendUserBody = z.infer<
  typeof adminUnsuspendUserBodySchema
>;

/** GET /v1/admin/users/:userId — one user. */
export const adminUserDetailResponseSchema = z.object({
  user: adminUserSummarySchema,
  signInMethods: z.array(z.string()),
  lastSeenAt: z.string().nullable(),
  teams: z.array(adminUserTeamSchema),
  billing: z
    .object({
      accounts: z.array(adminUserBillingAccountSchema),
      ledger: z.array(adminUserLedgerEntrySchema),
    })
    .nullable(),
  /** Null when the account is not suspended. */
  suspension: adminUserSuspensionSchema.nullable(),
});
export type AdminUserDetailResponse = z.infer<
  typeof adminUserDetailResponseSchema
>;
