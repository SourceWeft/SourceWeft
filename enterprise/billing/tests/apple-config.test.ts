import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "vitest";
import {
  defaultBillingCatalog,
  parseBillingCatalog,
} from "../src/catalog/billing-catalog";
import {
  readBillingConfig,
  validateBillingConfiguration,
} from "../src/server/config";
import { subscriptionIdentity } from "../src/server/subscription-policy";

const url = "http://localhost:3000";
const apple = { bundleId: "example.app", appAppleId: 1234567890 };
const appleProductId = { monthly: "pro.monthly", yearly: "pro.yearly" };
const withApple = (changes: { apple?: unknown; appleProductId?: unknown }) => ({
  ...defaultBillingCatalog,
  ...("apple" in changes ? { apple: changes.apple } : {}),
  plans: {
    ...defaultBillingCatalog.plans,
    pro: {
      ...defaultBillingCatalog.plans.pro,
      ...("appleProductId" in changes
        ? { appleProductId: changes.appleProductId }
        : {}),
    },
  },
});
const catalog = parseBillingCatalog(withApple({ apple, appleProductId }));
const pem = (namedCurve: string) =>
  generateKeyPairSync("ec", { namedCurve })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
const env = {
  SOURCEWEFT_SAAS_ENABLED: "true",
  APPLE_IAP_ISSUER_ID: "issuer",
  APPLE_IAP_KEY_ID: "key",
  APPLE_IAP_PRIVATE_KEY: pem("prime256v1"),
};

test("Apple purchases stay off without the catalog block, whatever the key", () => {
  assert.equal(readBillingConfig(env, url, defaultBillingCatalog).apple, null);
  assert.equal(
    readBillingConfig(
      { ...env, SOURCEWEFT_SAAS_ENABLED: "false" },
      url,
      catalog,
    ).apple,
    null,
  );
});

test("the catalog block switches Apple on beside the checkout provider", () => {
  const config = readBillingConfig(env, url, catalog);
  assert.equal(config.provider, "none");
  assert.equal(config.apple?.bundleId, "example.app");
  assert.deepEqual(config.apple?.proProductIds, appleProductId);
  validateBillingConfiguration(config);
  // One line with escaped line breaks, as an env file holds it.
  validateBillingConfiguration(
    readBillingConfig(
      {
        ...env,
        APPLE_IAP_PRIVATE_KEY: env.APPLE_IAP_PRIVATE_KEY.replace(/\n/g, "\\n"),
      },
      url,
      catalog,
    ),
  );
});

test("startup fails naming the missing or wrong key, without quoting it", () => {
  for (const name of [
    "APPLE_IAP_ISSUER_ID",
    "APPLE_IAP_KEY_ID",
    "APPLE_IAP_PRIVATE_KEY",
  ])
    assert.throws(
      () =>
        validateBillingConfiguration(
          readBillingConfig({ ...env, [name]: " " }, url, catalog),
        ),
      new RegExp(name),
    );
  for (const value of ["secret-text", pem("secp384r1")])
    assert.throws(
      () =>
        validateBillingConfiguration(
          readBillingConfig(
            { ...env, APPLE_IAP_PRIVATE_KEY: value },
            url,
            catalog,
          ),
        ),
      (error: Error) =>
        error.message.includes("APPLE_IAP_PRIVATE_KEY") &&
        !error.message.includes(value),
    );
});

test("the catalog rejects half an Apple setup", () => {
  for (const broken of [
    { apple },
    { appleProductId },
    { apple, appleProductId: { monthly: "same", yearly: "same" } },
    { apple: { ...apple, appAppleId: 0 }, appleProductId },
    { apple, appleProductId: { monthly: "pro.monthly" } },
  ])
    assert.throws(
      () => parseBillingCatalog(withApple(broken)),
      /Invalid billing catalog/,
    );
});

test("each run of an Apple subscription is its own identity", () => {
  const run = (billingOrderId: string, paymentEnvironment = "production") =>
    subscriptionIdentity({
      provider: "apple",
      teamId: "team",
      externalSubscriptionId: "100",
      billingOrderId,
      metadata: { paymentEnvironment },
    });
  assert.equal(run("order-1"), run("order-1"));
  assert.notEqual(run("order-1"), run("order-2"));
  assert.notEqual(run("order-1"), run("order-1", "sandbox"));
});
