import assert from "node:assert/strict";
import { test } from "vitest";
import {
  buildVisionFallbackPreflightBilling,
  mergePreflightBilling,
  type VisionFallbackBillingItem,
} from "./vision-fallback";

function billingItem(input: {
  imageId: string;
  imageFileName: string;
  consumedCredits: number;
}): VisionFallbackBillingItem {
  return {
    imageId: input.imageId,
    imageFileName: input.imageFileName,
    gatewayConfigId: "gateway-1",
    profileAlias: "vision-profile",
    modelAlias: "vision-model",
    billingMetadata: {},
    meteredCall: {
      id: `vision-fallback:message-1:${input.imageId}`,
      operation: "chat.vision_fallback",
      modelKind: "vision",
      modelAlias: "vision-model",
      profileAlias: "vision-profile",
      gatewayConfigId: "gateway-1",
      billingStatus: "metered",
      consumedCredits: input.consumedCredits,
      billedBy: "provider_cost",
      skipReason: null,
      idempotencyKey: `vision-fallback:message-1:${input.imageId}`,
      referenceId: `thread:thread-1:message:message-1:image:${input.imageId}:vision-fallback`,
      providerCostUsd: 0.004,
      pricingSnapshot: { input: 1 },
      billing: {
        teamId: "team-1",
        availableCredits: 96,
        consumedThisCycle: input.consumedCredits,
        idempotencyReplayed: false,
      },
    },
  };
}

test("mergePreflightBilling concatenates two settled traces, base first", () => {
  const base = buildVisionFallbackPreflightBilling({
    items: [
      billingItem({
        imageId: "image-1",
        imageFileName: "receipt.png",
        consumedCredits: 4,
      }),
    ],
  });
  const extra = buildVisionFallbackPreflightBilling({
    items: [
      billingItem({
        imageId: "image-2",
        imageFileName: "diagram.png",
        consumedCredits: 6,
      }),
    ],
  });

  const merged = mergePreflightBilling(base, extra);

  assert.equal(merged.length, 2);
  assert.deepEqual(merged, [...base, ...extra]);
  const totalCredits = merged.reduce(
    (sum, trace) => sum + trace.consumedCredits,
    0,
  );
  const baseCredits = base.reduce((sum, trace) => sum + trace.consumedCredits, 0);
  const extraCredits = extra.reduce((sum, trace) => sum + trace.consumedCredits, 0);
  assert.equal(totalCredits, baseCredits + extraCredits);
});

test("mergePreflightBilling returns the other list when one side is nullish", () => {
  const extra = buildVisionFallbackPreflightBilling({
    items: [
      billingItem({
        imageId: "image-1",
        imageFileName: "receipt.png",
        consumedCredits: 4,
      }),
    ],
  });

  assert.equal(
    mergePreflightBilling(
      undefined as unknown as typeof extra,
      extra,
    ),
    extra,
  );
  assert.equal(
    mergePreflightBilling(
      extra,
      undefined as unknown as typeof extra,
    ),
    extra,
  );
});
