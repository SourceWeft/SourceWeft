import type { Context, Hono } from "hono";
import {
  adminSuspendUserBodySchema,
  adminUnsuspendUserBodySchema,
  adminUserDetailResponseSchema,
  adminUserListQuerySchema,
  adminUserListResponseSchema,
} from "@sourceweft/contracts";
import { getBillingDeploymentCapabilities } from "../../billing-host/bindings";
import {
  getUserForAdmin,
  listUsersForAdmin,
} from "../../modules/admin-users/repository";
import { isMarketAdmin } from "../../modules/market/admin";
import {
  suspendUser,
  unsuspendUser,
} from "../../modules/user-suspension/service";
import { getSessionUserId } from "../middleware/auth-session";
import { ApiError, ApiResponse } from "../response/api-response";
import { requireSkillMarketAdmin } from "./skills-market-admin";

/**
 * A user the account is forbidden to suspend: the acting admin themselves or
 * any other admin. Guards the suspend route only — restoring is never blocked,
 * so a user suspended before joining the admin list can still be restored.
 */
function assertSuspendable(targetUserId: string, actorUserId: string) {
  if (targetUserId === actorUserId || isMarketAdmin(targetUserId)) {
    throw new ApiError(
      409,
      "ADMIN_USER_PROTECTED",
      "Admin accounts cannot be suspended.",
    );
  }
}

/** The latest detail view, or a 404 if the user does not exist. */
async function requireUserDetail(c: Context, userId: string) {
  const detail = await getUserForAdmin(userId, {
    includeBilling: getBillingDeploymentCapabilities().billing.available,
  });
  if (!detail) throw ApiError.notFound("User not found");
  return detail;
}

/**
 * Registered users, for an admin to look up or act on. Admins are the market
 * admins for now; every route checks on its own.
 */
export function registerAdminUserRoutes(app: Hono) {
  app.get("/v1/admin/users", async (c) => {
    await requireSkillMarketAdmin(c);
    // The schema drops unknown parameters and takes only the offered page sizes.
    const input = adminUserListQuerySchema.safeParse(c.req.query());
    if (!input.success) {
      throw ApiError.validation(
        input.error.flatten() as Record<string, unknown>,
      );
    }
    const billingAvailable =
      getBillingDeploymentCapabilities().billing.available;
    if (input.data.plan && !billingAvailable) {
      throw ApiError.validation({
        plan: "This deployment has no billing to filter by.",
      });
    }
    const page = await listUsersForAdmin(input.data);
    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminUserListResponseSchema.parse({ ...page, billingAvailable }),
    );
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

  app.post("/v1/admin/users/:userId/suspension", async (c) => {
    const session = await requireSkillMarketAdmin(c);
    const actorUserId = getSessionUserId(session);
    const targetUserId = c.req.param("userId");
    assertSuspendable(targetUserId, actorUserId);

    const body = adminSuspendUserBodySchema.safeParse(await readJsonBody(c));
    if (!body.success) {
      throw ApiError.validation(
        body.error.flatten() as Record<string, unknown>,
      );
    }

    // Reject an unknown user before recording anything: the suspension tables
    // carry no foreign key to `user`, so a ghost id would otherwise be stored.
    await requireUserDetail(c, targetUserId);
    await suspendUser({ actorUserId, targetUserId, reason: body.data.reason });

    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminUserDetailResponseSchema.parse(
        await requireUserDetail(c, targetUserId),
      ),
    );
  });

  app.delete("/v1/admin/users/:userId/suspension", async (c) => {
    const session = await requireSkillMarketAdmin(c);
    const actorUserId = getSessionUserId(session);
    const targetUserId = c.req.param("userId");
    // No `assertSuspendable` here: the suspend route's self/admin guard keeps an
    // admin from being suspended in the first place, but a user suspended before
    // being added to the admin list must still be restorable (Issue #783).
    // Restoring an account that is not suspended is a harmless no-op.

    const body = adminUnsuspendUserBodySchema.safeParse(await readJsonBody(c));
    if (!body.success) {
      throw ApiError.validation(
        body.error.flatten() as Record<string, unknown>,
      );
    }

    await requireUserDetail(c, targetUserId);
    await unsuspendUser({
      actorUserId,
      targetUserId,
      reason: body.data.reason,
    });

    c.header("Cache-Control", "no-store");
    return ApiResponse.success(
      c,
      adminUserDetailResponseSchema.parse(
        await requireUserDetail(c, targetUserId),
      ),
    );
  });
}

/** Parse the JSON body, tolerating an absent body (DELETE sends none). */
async function readJsonBody(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw ApiError.invalidJson();
  }
}
