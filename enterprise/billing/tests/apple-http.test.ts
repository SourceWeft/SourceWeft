import assert from "node:assert/strict";
import { Hono, type Context } from "hono";
import { test } from "vitest";
import {
  registerApplePurchaseRoutes,
  registerAppleWebhook,
  type AppleSubscriptionService,
} from "../src/integrations/apple";
import type { BillingHttpHost } from "../src/integrations/http-host";
import { BillingError } from "../src/server/errors";

class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  static unauthorized = () => new ApiError(401, "UNAUTHORIZED", "");
  static forbidden = () => new ApiError(403, "FORBIDDEN", "");
  static notFound = () => new ApiError(404, "NOT_FOUND", "");
  static invalidJson = () => new ApiError(400, "INVALID_JSON", "");
  static validation = () => new ApiError(400, "VALIDATION", "");
}

function harness(service: Partial<AppleSubscriptionService>) {
  const app = new Hono();
  app.onError((error, c) =>
    c.json(
      { code: (error as ApiError).code },
      ((error as ApiError).statusCode ?? 500) as 400,
    ),
  );
  const host = {
    requireSession: async (c: Context) =>
      c.req.header("x-user")
        ? { user: { id: c.req.header("x-user")!, email: "a@example.invalid" } }
        : null,
    getSessionUserId: (session: { user: { id: string } }) => session.user.id,
    workspaceService: {
      findPersonalOrganizationMembershipByUser: async (userId: string) => ({
        organizationId: `personal-${userId}`,
      }),
    },
    onboardingService: { ensurePersonalTeamForUser: async () => undefined },
    ApiError,
    ApiResponse: { success: (c: Context, data: object) => c.json({ data }) },
  } as unknown as BillingHttpHost;
  registerApplePurchaseRoutes(app, service as AppleSubscriptionService, host);
  registerAppleWebhook(app, service as AppleSubscriptionService);
  return (path: string, body: unknown, user?: string) =>
    app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(user ? { "x-user": user } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

test("purchases are reported for the signed-in person's own account", async () => {
  const calls: unknown[] = [];
  const post = harness({
    async claim(signed, claimant) {
      calls.push([signed, claimant]);
      return [{ transactionId: "1", outcome: "active" as const }];
    },
    async purchaseIntent(teamId) {
      calls.push(teamId);
      return {
        appAccountToken: "token",
        productIds: { monthly: "m", yearly: "y" },
      };
    },
  });
  const path = "/v1/billing/apple/transactions";
  assert.equal((await post(path, { signedTransactions: ["a"] })).status, 401);
  assert.equal(
    (await post("/v1/billing/apple/purchase-intent", {})).status,
    401,
  );
  for (const body of [
    "not json",
    {},
    { signedTransactions: [] },
    { signedTransactions: Array(21).fill("a") },
  ])
    assert.equal((await post(path, body, "u1")).status, 400);
  assert.deepEqual(calls, []);

  const response = await post(
    path,
    // A client cannot name another account.
    { signedTransactions: ["a"], teamId: "someone-else" },
    "u1",
  );
  assert.deepEqual(await response.json(), {
    data: { results: [{ transactionId: "1", outcome: "active" }] },
  });
  await post("/v1/billing/apple/purchase-intent", {}, "u1");
  assert.deepEqual(calls, [
    [["a"], { teamId: "personal-u1", userId: "u1" }],
    "personal-u1",
  ]);
});

test("a notification is acknowledged only after it is stored", async () => {
  let kicked = 0;
  let failure: BillingError | null = null;
  const post = harness({
    async receive() {
      if (failure) throw failure;
    },
    kick() {
      kicked += 1;
    },
  });
  const path = "/v1/billing/webhooks/apple";
  assert.equal((await post(path, { signedPayload: "ok" })).status, 200);
  assert.equal(kicked, 1);
  assert.equal((await post(path, {})).status, 400);
  assert.equal((await post(path, "not json")).status, 400);
  for (const status of [401, 503]) {
    failure = new BillingError("APPLE_TEST", status, "test");
    assert.equal((await post(path, { signedPayload: "x" })).status, status);
  }
  assert.equal(kicked, 1);
});
