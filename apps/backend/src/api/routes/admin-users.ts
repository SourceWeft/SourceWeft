import type { Hono } from "hono";
import {
  adminUserDetailResponseSchema,
  adminUserListQuerySchema,
  adminUserListResponseSchema,
} from "@sourceweft/contracts";
import { getBillingDeploymentCapabilities } from "../../billing-host/bindings";
import {
  getUserForAdmin,
  InvalidAdminUserCursorError,
  listUsersForAdmin,
} from "../../modules/admin-users/repository";
import { ApiError, ApiResponse } from "../response/api-response";
import { requireSkillMarketAdmin } from "./skills-market-admin";

/**
 * Registered users, for an admin to look up. Read only. Admins are the market
 * admins for now; every route checks on its own.
 */
export function registerAdminUserRoutes(app: Hono) {
  app.get("/v1/admin/users", async (c) => {
    await requireSkillMarketAdmin(c);
    // The schema keeps only `query` and `cursor`: the page size is not the
    // caller's to choose.
    const input = adminUserListQuerySchema.safeParse(c.req.query());
    if (!input.success) {
      throw ApiError.validation(
        input.error.flatten() as Record<string, unknown>,
      );
    }
    const page = await listUsersForAdmin(input.data).catch((error: unknown) => {
      if (error instanceof InvalidAdminUserCursorError) {
        throw ApiError.validation({ cursor: error.message });
      }
      throw error;
    });
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(c, adminUserListResponseSchema.parse(page));
  });

  app.get("/v1/admin/users/:userId", async (c) => {
    await requireSkillMarketAdmin(c);
    const detail = await getUserForAdmin(c.req.param("userId"), {
      includeBilling: getBillingDeploymentCapabilities().billing.available,
    });
    if (!detail) throw ApiError.notFound("User not found");
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(c, adminUserDetailResponseSchema.parse(detail));
  });
}
