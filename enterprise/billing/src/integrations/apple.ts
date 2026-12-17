import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { appleTransactionsRequestSchema } from "@sourceweft/contracts";
import { BillingError } from "../server/errors";
import type { AppleSubscriptionService } from "../server/providers/apple/service";
import type { BillingHttpHost } from "./http-host";

export { AppStoreGateway } from "../server/providers/apple/gateway";
export { AppleSubscriptionService } from "../server/providers/apple/service";
export { PostgresAppleStateStore } from "../server/providers/apple/state";

/** Called by the signed-in iOS app. */
export function registerApplePurchaseRoutes(
  app: Hono,
  service: AppleSubscriptionService,
  host: BillingHttpHost,
) {
  const { ApiError, ApiResponse } = host;

  /** In-App Purchase sells the individual plan, so it is the personal account. */
  async function requireBuyer(context: Context) {
    const session = await host.requireSession(context);
    if (!session) throw ApiError.unauthorized();
    const userId = host.getSessionUserId(session);
    await host.onboardingService.ensurePersonalTeamForUser({ userId });
    const membership =
      await host.workspaceService.findPersonalOrganizationMembershipByUser(
        userId,
      );
    if (!membership) throw ApiError.notFound("Personal account not found");
    return { userId, teamId: membership.organizationId };
  }

  app.post("/v1/billing/apple/purchase-intent", async (c) => {
    const buyer = await requireBuyer(c);
    return ApiResponse.success(c, await service.purchaseIntent(buyer.teamId));
  });

  app.post(
    "/v1/billing/apple/transactions",
    bodyLimit({ maxSize: 512 * 1024 }),
    async (c) => {
      const buyer = await requireBuyer(c);
      const parsed = appleTransactionsRequestSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success)
        throw ApiError.validation(
          parsed.error.flatten() as Record<string, unknown>,
        );
      return ApiResponse.success(c, {
        results: await service.claim(parsed.data.signedTransactions, buyer),
      });
    },
  );
}

/** App Store Server Notifications V2, for both production and sandbox. */
export function registerAppleWebhook(
  app: Hono,
  service: AppleSubscriptionService,
) {
  app.post(
    "/v1/billing/webhooks/apple",
    bodyLimit({ maxSize: 256 * 1024 }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const signedPayload = (body as { signedPayload?: unknown } | null)
        ?.signedPayload;
      if (typeof signedPayload !== "string")
        return c.json({ error: "APPLE_NOTIFICATION_INVALID" }, 400);
      try {
        await service.receive(signedPayload);
      } catch (error) {
        // Apple delivers again after any answer that is not a success.
        if (error instanceof BillingError)
          return c.json(
            { error: error.code },
            error.statusCode as ContentfulStatusCode,
          );
        throw error;
      }
      service.kick();
      return c.text("OK", 200);
    },
  );
}
