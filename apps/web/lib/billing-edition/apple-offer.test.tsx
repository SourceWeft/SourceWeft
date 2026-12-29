// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import type { DeploymentCapabilities } from "@sourceweft/contracts/deployment-capabilities";
import { mount, unmountAll } from "@/test/react";
import { resetNativeHostForTests } from "../native-host";
import {
  DeploymentCapabilitiesProvider,
  useApplePurchaseOffer,
  useBillingTabAllowed,
  useCheckoutAvailable,
} from "./capabilities";

const productIds = { monthly: "pro.monthly", yearly: "pro.yearly" };

function Probe() {
  return (
    <output>
      {JSON.stringify({
        offer: useApplePurchaseOffer(),
        tab: useBillingTabAllowed(),
        checkout: useCheckoutAvailable(),
      })}
    </output>
  );
}

async function show(
  host: { platform?: string; storePurchases?: boolean },
  sellsThroughApple = true,
) {
  if (host.platform)
    window.__SOURCEWEFT_NATIVE__ = {
      kind: "mobile",
      platform: host.platform,
      capabilities: host.storePurchases ? ["storePurchases"] : [],
      invoke: (async () => ({})) as never,
      listen: async () => async () => {},
    };
  const initialCapabilities = {
    edition: "commercial",
    billing: {
      available: true,
      checkout: true,
      topup: true,
      teamSubscriptions: true,
      ...(sellsThroughApple ? { applePurchases: { productIds } } : {}),
    },
  } as unknown as DeploymentCapabilities;
  await mount(
    <DeploymentCapabilitiesProvider initialCapabilities={initialCapabilities}>
      <Probe />
    </DeploymentCapabilitiesProvider>,
  );
  return JSON.parse(document.querySelector("output")!.textContent!);
}

afterEach(async () => {
  await unmountAll();
  delete window.__SOURCEWEFT_NATIVE__;
  resetNativeHostForTests();
});

test("the iOS app offers Apple's products and never our checkout", async () => {
  expect(await show({ platform: "ios", storePurchases: true })).toEqual({
    offer: { productIds },
    tab: true,
    checkout: false,
  });
});

test("an older iOS build, or a deployment without Apple products, keeps Billing hidden", async () => {
  const hidden = { offer: null, tab: false, checkout: false };
  expect(await show({ platform: "ios" })).toEqual(hidden);
  await unmountAll();
  resetNativeHostForTests();
  expect(await show({ platform: "ios", storePurchases: true }, false)).toEqual(
    hidden,
  );
});

test("the website and the Android app are unchanged", async () => {
  const web = { offer: null, tab: true, checkout: true };
  expect(await show({})).toEqual(web);
  await unmountAll();
  resetNativeHostForTests();
  expect(await show({ platform: "android" })).toEqual(web);
});
