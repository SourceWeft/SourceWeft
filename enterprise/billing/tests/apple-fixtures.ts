import type {
  AppleGateway,
  AppleNotification,
  AppleSubscription,
  AppleTransaction,
} from "../src/server/providers/apple/types";
import { BillingError } from "../src/server/errors";
import type {
  AppleBillingConfig,
  BillingRuntimeConfig,
} from "../src/server/types";
import { runtimeConfig } from "./test-fixtures";

export const appleConfig: AppleBillingConfig = {
  issuerId: "issuer",
  keyId: "key",
  privateKey: "unused",
  bundleId: "example.app",
  appAppleId: 1234567890,
  proProductIds: { monthly: "pro.monthly", yearly: "pro.yearly" },
};

export const appleRuntimeConfig: BillingRuntimeConfig = {
  ...runtimeConfig,
  saasEnabled: true,
  apple: appleConfig,
};

const DAY = 86_400_000;

export function appleTransaction(
  input: Partial<AppleTransaction> & { originalTransactionId: string },
): AppleTransaction {
  const purchasedAt = input.purchasedAt ?? new Date(Date.now() - 60_000);
  return {
    environment: "production",
    transactionId: input.originalTransactionId,
    productId: "pro.monthly",
    expiresAt: new Date(purchasedAt.getTime() + 30 * DAY),
    revokedAt: null,
    appAccountToken: null,
    familyShared: false,
    priceMilliunits: 9900,
    currency: "USD",
    ...input,
    purchasedAt,
  };
}

/** Apple's side of the conversation: what it currently says about each id. */
export class FakeAppleGateway implements AppleGateway {
  subscriptions = new Map<string, AppleSubscription>();
  offline = false;

  set(
    transaction: AppleTransaction,
    status: AppleSubscription["status"] = "active",
    autoRenews = true,
  ) {
    this.subscriptions.set(
      `${transaction.environment}:${transaction.originalTransactionId}`,
      { status, transaction, autoRenews },
    );
    return transaction;
  }

  /** Stands in for the signed text; `verify*` reads it back. */
  sign(value: AppleTransaction | AppleNotification) {
    return JSON.stringify(value);
  }

  async verifyTransaction(signed: string) {
    if (signed === "forged")
      throw new BillingError("APPLE_SIGNATURE_INVALID", 401, "forged");
    const value = JSON.parse(signed) as AppleTransaction;
    return {
      ...value,
      purchasedAt: new Date(value.purchasedAt),
      expiresAt: value.expiresAt && new Date(value.expiresAt),
      revokedAt: value.revokedAt && new Date(value.revokedAt),
    };
  }

  async verifyNotification(signed: string) {
    if (signed === "forged")
      throw new BillingError("APPLE_SIGNATURE_INVALID", 401, "forged");
    return JSON.parse(signed) as AppleNotification;
  }

  async getSubscription(
    environment: AppleTransaction["environment"],
    originalTransactionId: string,
  ) {
    if (this.offline)
      throw new BillingError("APPLE_UNAVAILABLE", 503, "offline");
    return (
      this.subscriptions.get(`${environment}:${originalTransactionId}`) ?? null
    );
  }
}
