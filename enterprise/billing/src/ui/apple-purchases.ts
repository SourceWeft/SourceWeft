import type {
  AppleTransactionOutcome,
  AppleTransactionsResponse,
  ApplePurchaseIntentResponse,
} from "@sourceweft/contracts";

/** The most transactions the server takes in one report. */
const REPORT_BATCH = 20;
/** Coming back to the app must not repeat an unanswered report every few seconds. */
const REPEAT_AFTER_MS = 60_000;

export type AppStoreProduct = {
  id: string;
  /** The price as the App Store writes it for this person's country. */
  displayPrice: string;
};
export type AppStoreTransaction = {
  transactionId: string;
  signedTransaction: string;
};
/** The iOS app's StoreKit plugin. Failures reject with `{ code, message }`. */
export type AppStore = {
  products(productIds: string[]): Promise<{ products: AppStoreProduct[] }>;
  purchase(
    productId: string,
    appAccountToken: string,
  ): Promise<{
    status: "purchased" | "pending" | "cancelled";
    transaction?: AppStoreTransaction | null;
  }>;
  unfinished(): Promise<{ transactions: AppStoreTransaction[] }>;
  finish(transactionId: string): Promise<unknown>;
  restore(): Promise<{
    status: "restored" | "cancelled";
    transactions: AppStoreTransaction[];
  }>;
  manageSubscriptions(): Promise<unknown>;
};

export type ApplePurchaseClient = {
  createApplePurchaseIntent(): Promise<ApplePurchaseIntentResponse>;
  submitAppleTransactions(input: {
    signedTransactions: string[];
  }): Promise<AppleTransactionsResponse>;
};

/**
 * - `confirming`: paid, but the server has not confirmed it yet.
 * - `none`: there was nothing to report.
 */
export type ApplePurchaseResult =
  Exclude<AppleTransactionOutcome, "pending"> | "confirming" | "none";
export type ApplePurchaseAttempt =
  ApplePurchaseResult | "cancelled" | "ask_to_buy";

/**
 * Outcomes the server has on record, so StoreKit may forget the transaction.
 * `other_account` is not one: the server learns of that purchase for good when
 * its own account reports it. `rejected` stays so that support can look at it.
 */
const RECORDED: ReadonlySet<AppleTransactionOutcome> = new Set([
  "active",
  "scheduled",
  "conflict",
  "inactive",
]);
/** With several purchases at once, the one that matters most to the person. */
const PRECEDENCE: ApplePurchaseResult[] = [
  "active",
  "confirming",
  "scheduled",
  "conflict",
  "other_account",
  "rejected",
  "inactive",
];

/**
 * Buying Pro in the iOS app.
 *
 * A transaction is finished only after the server has it on record. Until then
 * StoreKit keeps returning it, so a purchase cut short by a crash or a lost
 * connection is reported again by the next {@link settle}.
 */
export class ApplePurchases {
  private settling: Promise<ApplePurchaseResult> | null = null;
  /** Restored purchases are finished already, so StoreKit does not hold them. */
  private readonly unconfirmed = new Map<string, AppStoreTransaction>();
  private last: {
    ids: string;
    at: number;
    result: ApplePurchaseResult;
  } | null = null;

  constructor(
    private readonly input: {
      store: AppStore;
      client: ApplePurchaseClient;
      /** The account's plan may have changed. */
      onRecorded(): void;
    },
  ) {}

  async products(productIds: string[]) {
    return (await this.input.store.products(productIds)).products;
  }

  /** Shows Apple's purchase sheet. */
  async buy(productId: string): Promise<ApplePurchaseAttempt> {
    const { appAccountToken } =
      await this.input.client.createApplePurchaseIntent();
    const { status, transaction } = await this.input.store.purchase(
      productId,
      appAccountToken,
    );
    if (status === "cancelled") return "cancelled";
    if (status === "pending") return "ask_to_buy";
    return transaction ? this.report([transaction]) : this.settle(true);
  }

  /** Asks for the Apple password, so only on a tap. */
  async restore(): Promise<ApplePurchaseAttempt> {
    const { status, transactions } = await this.input.store.restore();
    return status === "cancelled" ? "cancelled" : this.report(transactions);
  }

  manage() {
    return this.input.store.manageSubscriptions();
  }

  /** Reports every purchase still unconfirmed. Safe to call at any time. */
  settle(now = false): Promise<ApplePurchaseResult> {
    return (this.settling ??= this.settleUnfinished(now).finally(() => {
      this.settling = null;
    }));
  }

  private async settleUnfinished(now: boolean): Promise<ApplePurchaseResult> {
    const held = await this.input.store.unfinished();
    const transactions = [
      ...new Map([
        ...this.unconfirmed,
        ...held.transactions.map((item) => [item.transactionId, item] as const),
      ]).values(),
    ];
    const ids = transactions
      .map((transaction) => transaction.transactionId)
      .sort()
      .join();
    if (
      !now &&
      this.last?.ids === ids &&
      Date.now() - this.last.at < REPEAT_AFTER_MS
    )
      return this.last.result;
    const result = await this.report(transactions);
    this.last = { ids, at: Date.now(), result };
    return result;
  }

  private async report(
    transactions: AppStoreTransaction[],
  ): Promise<ApplePurchaseResult> {
    const seen = new Set<ApplePurchaseResult>();
    let recorded = false;
    for (let start = 0; start < transactions.length; start += REPORT_BATCH) {
      const batch = transactions.slice(start, start + REPORT_BATCH);
      for (const item of batch) this.unconfirmed.set(item.transactionId, item);
      let results: AppleTransactionsResponse["results"];
      try {
        ({ results } = await this.input.client.submitAppleTransactions({
          signedTransactions: batch.map((item) => item.signedTransaction),
        }));
      } catch {
        // Paid all the same: they stay unfinished and are reported again.
        seen.add("confirming");
        break;
      }
      for (const [index, transaction] of batch.entries()) {
        const outcome = results[index]?.outcome ?? "pending";
        seen.add(outcome === "pending" ? "confirming" : outcome);
        if (outcome !== "pending")
          this.unconfirmed.delete(transaction.transactionId);
        if (!RECORDED.has(outcome)) continue;
        recorded = true;
        // One that stays unfinished is only reported once more.
        await this.input.store
          .finish(transaction.transactionId)
          .catch(() => undefined);
      }
    }
    if (recorded) this.input.onRecorded();
    return PRECEDENCE.find((result) => seen.has(result)) ?? "none";
  }
}

/** The `code` of a failed App Store or API call. */
export function applePurchaseErrorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : null;
}

/** Whether Apple charges for this plan now, or may still collect a payment. */
export function isBilledByApple(
  subscription: { provider: string; status: string } | null | undefined,
) {
  return subscription?.provider === "apple" && isOpenSubscription(subscription);
}

/** Not ended. While one is open the server refuses a second plan. */
export function isOpenSubscription(
  subscription: { status: string } | null | undefined,
) {
  return (
    !!subscription &&
    !["inactive", "canceled", "expired"].includes(subscription.status)
  );
}
