export type AppleEnvironment = "production" | "sandbox";

/** The fields this module uses from a transaction whose signature was checked. */
export type AppleTransaction = {
  environment: AppleEnvironment;
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  purchasedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  appAccountToken: string | null;
  familyShared: boolean;
  /** In thousandths of the currency's main unit, as Apple reports it. */
  priceMilliunits: number | null;
  currency: string | null;
};

export type AppleSubscription = {
  status: "active" | "expired" | "billing_retry" | "grace_period" | "revoked";
  /** The newest transaction: the current period, or the last one that ended. */
  transaction: AppleTransaction;
  autoRenews: boolean;
};

export type AppleNotification = {
  id: string;
  environment: AppleEnvironment;
  type: string;
  subtype: string | null;
  /** Absent on notifications that are not about a purchase, such as TEST. */
  transaction: AppleTransaction | null;
};

/** Everything this module needs from Apple. Every result is signature-checked. */
export interface AppleGateway {
  verifyTransaction(signedTransaction: string): Promise<AppleTransaction>;
  verifyNotification(signedPayload: string): Promise<AppleNotification>;
  /**
   * Apple's current state. Throws `APPLE_PURCHASE_NOT_FOUND` when Apple does not
   * list the id, which also happens shortly after a purchase.
   */
  getSubscription(
    environment: AppleEnvironment,
    originalTransactionId: string,
  ): Promise<AppleSubscription>;
}
