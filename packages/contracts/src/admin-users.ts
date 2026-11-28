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
});
export type AdminUserSummary = z.infer<typeof adminUserSummarySchema>;

export const adminUserListQuerySchema = z.object({
  query: z.string().trim().max(200).optional(),
  cursor: z.string().max(300).optional(),
});
export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;

export const adminUserListResponseSchema = z.object({
  items: z.array(adminUserSummarySchema),
  /** Null on the last page. */
  nextCursor: z.string().nullable(),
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
});
export type AdminUserDetailResponse = z.infer<
  typeof adminUserDetailResponseSchema
>;
