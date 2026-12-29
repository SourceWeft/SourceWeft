import type { AppleTransactionOutcome } from "@sourceweft/contracts";
import { BillingError } from "../../errors";
import type { BillingAlertSink, BillingLogger } from "../../host";
import { triggerSafely } from "../../payment-reversal";
import type { BillingService } from "../../service";
import { INDIVIDUAL_PRO_PLAN, serialDrain } from "../../service-helpers";
import type { BillingStore } from "../../store-port";
import {
  assertSubscriptionPurchaseAllowed,
  terminalSubscription,
} from "../../subscription-policy";
import type {
  AppleBillingConfig,
  BillingOrderState,
  BillingSubscriptionState,
  TeamSubscriptionSnapshot,
} from "../../types";
import type { AppleStateStore, PendingAppleNotification } from "./state";
import type {
  AppleEnvironment,
  AppleGateway,
  AppleSubscription,
  AppleTransaction,
} from "./types";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Covers a small difference between Apple's clock and ours on a new purchase. */
const CLOCK_SKEW_MS = 5 * SECOND;
const NOTIFICATION_BATCH = 100;
const DUE_BATCH = 50;
/** The scheduler shares its tick with other work, so one pass stays short. */
const DRAIN_BUDGET_MS = 30 * SECOND;
/** About ten minutes of failures, given the growing pauses between them. */
const ALERT_AFTER_FAILURES = 5;
/** About three days. */
const GIVE_UP_NOT_FOUND_AFTER = 100;

type Claimant = { teamId: string; userId: string };
/** `unclaimed`: nobody we know made this purchase. Only without a claimant. */
type SyncOutcome = AppleTransactionOutcome | "unclaimed";
type SyncResult = { outcome: SyncOutcome; teamId: string | null };
type Applied = { outcome: AppleTransactionOutcome; nextCheckAt: Date | null };
/** A transaction checked to be one of our products, with a period. */
type ProTransaction = AppleTransaction & { expiresAt: Date };

/** Apple's price in the currency's minor unit, which orders are kept in. */
export function toMinorUnits(
  priceMilliunits: number | null,
  currency: string | null,
): number | null {
  if (priceMilliunits === null || !currency) return null;
  const digits =
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  return Math.round((priceMilliunits * 10 ** digits) / 1000);
}

/** After a period ended: hourly for a day, then daily. */
function checkAgainAfterEnd(now: Date, periodEnd: Date) {
  const interval = now.getTime() - periodEnd.getTime() < DAY ? HOUR : DAY;
  return new Date(now.getTime() + interval);
}

/**
 * Pro bought with Apple In-App Purchase.
 *
 * Everything goes through {@link sync}, which asks Apple for the subscription's
 * current state and applies that. The app reporting a purchase, Apple's
 * notifications and the schedule only say *when* to look, never *what*
 * happened, so repeated, late or reordered signals cannot do harm.
 */
export class AppleSubscriptionService {
  private readonly drainSerially = serialDrain(() => this.drainPending());
  /** Syncs that have not asked Apple yet, which an equal request can share. */
  private readonly queued = new Map<string, Promise<SyncResult>>();

  constructor(
    private readonly input: {
      config: AppleBillingConfig;
      gateway: AppleGateway;
      state: AppleStateStore;
      store: BillingStore;
      billing: BillingService;
      alerts: BillingAlertSink;
      logger: BillingLogger;
    },
  ) {}

  /** What the app needs to open Apple's purchase sheet; refuses a second plan. */
  async purchaseIntent(teamId: string) {
    assertSubscriptionPurchaseAllowed(
      await this.input.store.getSubscriptionByTeam(teamId),
    );
    return {
      appAccountToken: await this.input.state.accountToken(teamId),
      productIds: { ...this.input.config.proProductIds },
    };
  }

  /** Purchases reported by the app, answered in the order they were sent. */
  async claim(signedTransactions: string[], claimant: Claimant) {
    const synced = new Map<string, SyncResult>();
    const results: Array<{
      transactionId: string | null;
      outcome: AppleTransactionOutcome;
    }> = [];
    for (const signed of signedTransactions) {
      let transaction: AppleTransaction;
      try {
        transaction = await this.input.gateway.verifyTransaction(signed);
      } catch (error) {
        if (
          !(error instanceof BillingError) ||
          error.code !== "APPLE_SIGNATURE_INVALID"
        )
          throw error;
        this.input.logger.warn("Rejected an unverifiable App Store purchase", {
          reason: error.details?.reason,
        });
        results.push({ transactionId: null, outcome: "rejected" });
        continue;
      }
      const { environment, originalTransactionId } = transaction;
      const key = `${environment}:${originalTransactionId}`;
      let result = synced.get(key);
      if (!result) {
        try {
          result = await this.sync(
            environment,
            originalTransactionId,
            claimant,
          );
        } catch (error) {
          if (!isNotFound(error)) throw error;
          // Must not hold up the other purchases in this report.
          result = { outcome: "pending", teamId: null };
        }
        synced.set(key, result);
      }
      results.push({
        transactionId: transaction.transactionId,
        outcome: result.outcome === "unclaimed" ? "rejected" : result.outcome,
      });
    }
    return results;
  }

  /** Stores a verified notification; {@link drain} acts on it. */
  async receive(signedPayload: string) {
    const notification =
      await this.input.gateway.verifyNotification(signedPayload);
    const transaction = notification.transaction;
    await this.input.store.insertWebhookEvent({
      provider: "apple",
      providerEventId: `${notification.environment}:${notification.id}`,
      eventType: notification.subtype
        ? `${notification.type}.${notification.subtype}`
        : notification.type,
      teamId: null,
      externalSubscriptionId: transaction?.originalTransactionId ?? null,
      payload: {
        type: notification.type,
        environment: notification.environment,
        originalTransactionId: transaction?.originalTransactionId ?? null,
        transactionId: transaction?.transactionId ?? null,
        priceMilliunits: transaction?.priceMilliunits ?? null,
        currency: transaction?.currency ?? null,
      },
      metadata: {},
    });
  }

  kick() {
    setImmediate(() => {
      void this.drain().catch((error: unknown) =>
        this.input.logger.error(
          "Apple notification processing failed; the scheduler will retry",
          { error: error instanceof Error ? error.message : String(error) },
        ),
      );
    });
  }

  /** Processes stored notifications, then subscriptions due for a check. */
  drain() {
    return this.drainSerially();
  }

  /** Makes our records match Apple's current state for one subscription. */
  sync(
    environment: AppleEnvironment,
    originalTransactionId: string,
    claimant?: Claimant,
  ): Promise<SyncResult> {
    const key = `${environment}:${originalTransactionId}:${claimant?.teamId ?? ""}`;
    const waiting = this.queued.get(key);
    if (waiting) return waiting;
    const leaveQueue = () => {
      if (this.queued.get(key) === result) this.queued.delete(key);
    };
    const result: Promise<SyncResult> = this.input.state
      .withLock(environment, originalTransactionId, () => {
        // A request from here on may know of something newer than this sync
        // reads, so it needs its own.
        leaveQueue();
        return this.syncLocked(environment, originalTransactionId, claimant);
      })
      .finally(leaveQueue);
    this.queued.set(key, result);
    return result;
  }

  private async syncLocked(
    environment: AppleEnvironment,
    originalTransactionId: string,
    claimant?: Claimant,
  ): Promise<SyncResult> {
    const { gateway, state, logger } = this.input;
    const apple = await gateway.getSubscription(
      environment,
      originalTransactionId,
    );
    const record = await state.getSubscription(
      environment,
      originalTransactionId,
    );
    const transaction = this.proTransaction(apple.transaction);
    if (!transaction) {
      logger.warn("An App Store purchase is not a Pro plan we sell", {
        environment,
        productId: apple.transaction.productId,
      });
      // A plan already running on it needs an operator (a product id was
      // removed from the catalog, say), so keep looking and keep warning.
      if (record)
        await state.saveSubscription({
          ...record,
          nextCheckAt: new Date(Date.now() + DAY),
        });
      return { outcome: "rejected", teamId: record?.teamId ?? null };
    }

    const owner = await this.findOwner(transaction, record?.teamId, claimant);
    if (!owner) {
      if (record)
        await state.saveSubscription({ ...record, nextCheckAt: null });
      return { outcome: "unclaimed", teamId: null };
    }
    if (claimant && owner.teamId !== claimant.teamId)
      return { outcome: "other_account", teamId: owner.teamId };

    if (record && record.teamId !== owner.teamId) {
      if (apple.status === "active" && startsLater(transaction)) {
        // The previous owner keeps the period that is still running.
        await state.saveSubscription({
          ...record,
          nextCheckAt: transaction.purchasedAt,
        });
        return { outcome: "scheduled", teamId: owner.teamId };
      }
      await this.release(record.teamId, transaction);
    }
    const save = (nextCheckAt: Date | null) =>
      state.saveSubscription({
        environment,
        originalTransactionId,
        teamId: owner.teamId,
        nextCheckAt,
      });
    // Saved first, so the schedule picks up whatever fails below.
    await save(new Date(Date.now() + MINUTE));
    const applied = await this.apply(apple, transaction, owner);
    await save(applied.nextCheckAt);
    return { outcome: applied.outcome, teamId: owner.teamId };
  }

  private proTransaction(transaction: AppleTransaction): ProTransaction | null {
    if (
      !transaction.expiresAt ||
      transaction.familyShared ||
      !this.interval(transaction.productId)
    )
      return null;
    return { ...transaction, expiresAt: transaction.expiresAt };
  }

  private interval(productId: string): "monthly" | "yearly" | null {
    const { monthly, yearly } = this.input.config.proProductIds;
    if (productId === monthly) return "monthly";
    if (productId === yearly) return "yearly";
    return null;
  }

  /**
   * The account that bought the current period, then the one on record, then the
   * person reporting it. Organizations without members are skipped: their
   * account was deleted, and whoever still pays Apple may move the plan to a
   * new one.
   */
  private async findOwner(
    transaction: AppleTransaction,
    recordedTeamId: string | undefined,
    claimant: Claimant | undefined,
  ): Promise<Claimant | null> {
    const buyerTeamId = transaction.appAccountToken
      ? await this.input.state.teamByAccountToken(transaction.appAccountToken)
      : null;
    for (const teamId of [buyerTeamId, recordedTeamId, claimant?.teamId]) {
      if (!teamId) continue;
      const members = await this.input.store.listTeamMemberUserIds(teamId);
      if (!members[0]) continue;
      return {
        teamId,
        userId: claimant?.teamId === teamId ? claimant.userId : members[0],
      };
    }
    return null;
  }

  private async apply(
    apple: AppleSubscription,
    transaction: ProTransaction,
    owner: Claimant,
  ): Promise<Applied> {
    const current = await this.current(owner.teamId, transaction);

    // A failed renewal never takes back a period that is already paid.
    const paid =
      apple.status === "active" ||
      (apple.status !== "revoked" &&
        transaction.expiresAt.getTime() > Date.now());
    if (!paid) {
      if (current) await this.end(apple, transaction, current);
      const mayStillCharge =
        apple.status === "billing_retry" || apple.status === "grace_period";
      return {
        outcome: "inactive",
        nextCheckAt: mayStillCharge
          ? checkAgainAfterEnd(new Date(), transaction.expiresAt)
          : null,
      };
    }

    if (startsLater(transaction))
      // Apple may renew before the paid period ends. Its credits belong to the
      // new period, so it is applied when that starts.
      return {
        outcome: current ? "active" : "scheduled",
        nextCheckAt: transaction.purchasedAt,
      };
    const startsIn = transaction.purchasedAt.getTime() - Date.now();
    if (startsIn >= 0)
      await new Promise((resolve) => setTimeout(resolve, startsIn + 1));
    if (transaction.expiresAt.getTime() <= Date.now())
      // Apple has not decided yet whether this one renews.
      return {
        outcome: current ? "active" : "inactive",
        nextCheckAt: checkAgainAfterEnd(new Date(), transaction.expiresAt),
      };

    const afterPeriod = new Date(transaction.expiresAt.getTime() + MINUTE);
    if (current) {
      await this.input.billing.syncSubscriptionSnapshot(
        this.snapshot(transaction, current, {
          status: "active",
          cancelAtPeriodEnd: !apple.autoRenews,
        }),
      );
      return { outcome: "active", nextCheckAt: afterPeriod };
    }

    try {
      await this.start(transaction, owner);
    } catch (error) {
      if (
        !(error instanceof BillingError) ||
        error.code !== "SUBSCRIPTION_ALREADY_ACTIVE"
      )
        throw error;
      // Another plan is paid for elsewhere. Pro starts here if that one ends
      // while Apple still has a paid period.
      const retryAt = new Date(Date.now() + 6 * HOUR);
      return {
        outcome: "conflict",
        nextCheckAt: retryAt < afterPeriod ? retryAt : afterPeriod,
      };
    }
    const started = await this.current(owner.teamId, transaction);
    if (started && !apple.autoRenews)
      await this.input.billing.syncSubscriptionSnapshot(
        this.snapshot(transaction, started, {
          status: "active",
          cancelAtPeriodEnd: true,
        }),
      );
    return { outcome: "active", nextCheckAt: afterPeriod };
  }

  /** The organization's plan, when it is this subscription and has not ended. */
  private async current(
    teamId: string,
    transaction: AppleTransaction,
  ): Promise<BillingSubscriptionState | null> {
    const current = await this.input.store.getSubscriptionByTeam(teamId);
    return current?.provider === "apple" &&
      current.externalSubscriptionId === transaction.originalTransactionId &&
      current.metadata.paymentEnvironment === transaction.environment &&
      !terminalSubscription(current.status)
      ? current
      : null;
  }

  private async start(transaction: ProTransaction, owner: Claimant) {
    const order = await this.openOrder(transaction, owner);
    await this.input.billing.fulfillOrder({
      orderId: order.id,
      externalPaymentId: transaction.transactionId,
      externalSubscriptionId: transaction.originalTransactionId,
      externalProductId: transaction.productId,
      currentPeriodStart: transaction.purchasedAt.toISOString(),
      currentPeriodEnd: transaction.expiresAt.toISOString(),
    });
  }

  /**
   * The order that starts this run of the subscription. A transaction normally
   * has one. It gets another when its order was already used up and Apple made
   * the same transaction valid again, which is how a reversed refund looks.
   */
  private async openOrder(
    transaction: ProTransaction,
    owner: Claimant,
  ): Promise<BillingOrderState> {
    const base = `${transaction.environment}:${transaction.transactionId}`;
    for (let run = 1; ; run += 1) {
      const order = await this.input.billing.recordStorePurchase({
        provider: "apple",
        checkoutReference: run === 1 ? base : `${base}:${run}`,
        userId: owner.userId,
        teamId: owner.teamId,
        billingInterval: this.interval(transaction.productId)!,
        externalPaymentId: transaction.transactionId,
        externalSubscriptionId: transaction.originalTransactionId,
        externalProductId: transaction.productId,
        amountTotal: toMinorUnits(
          transaction.priceMilliunits,
          transaction.currency,
        ),
        currency: transaction.currency?.toLowerCase() ?? null,
        metadata: { paymentEnvironment: transaction.environment },
      });
      if (order.status !== "fulfilled" && order.teamId === owner.teamId)
        return order;
    }
  }

  private async end(
    apple: AppleSubscription,
    transaction: ProTransaction,
    current: BillingSubscriptionState,
  ) {
    await this.input.billing.syncSubscriptionSnapshot(
      this.snapshot(transaction, current, {
        status:
          apple.status === "expired"
            ? "expired"
            : apple.status === "revoked"
              ? "canceled"
              : // Apple may still collect the payment, so no second plan yet.
                "unpaid",
        cancelAtPeriodEnd: current.cancelAtPeriodEnd,
      }),
    );
    if (apple.status === "revoked")
      await this.reportRefund(transaction, current.teamId);
    if (apple.status === "grace_period")
      await triggerSafely(this.input.alerts, this.input.logger, {
        alertKey: "billing:apple-grace-period",
        level: "error",
        source: "billing.apple",
        title: "App Store grace period is on",
        message:
          "Apple reports a subscription in its billing grace period. This deployment does not support that setting: turn it off in App Store Connect.",
        teamId: current.teamId,
      });
  }

  /** Ends the plan of an organization this subscription no longer belongs to. */
  private async release(teamId: string, transaction: ProTransaction) {
    const current = await this.current(teamId, transaction);
    if (!current) return;
    await this.input.billing.syncSubscriptionSnapshot(
      this.snapshot(transaction, current, {
        status: "canceled",
        cancelAtPeriodEnd: current.cancelAtPeriodEnd,
      }),
    );
  }

  private snapshot(
    transaction: ProTransaction,
    current: BillingSubscriptionState,
    state: Pick<TeamSubscriptionSnapshot, "status" | "cancelAtPeriodEnd">,
  ): TeamSubscriptionSnapshot {
    return {
      teamId: current.teamId,
      provider: "apple",
      planFamily: INDIVIDUAL_PRO_PLAN,
      ...state,
      confirmCoverage: state.status === "active",
      billingInterval: this.interval(transaction.productId)!,
      currentPeriodStart: transaction.purchasedAt.toISOString(),
      currentPeriodEnd: transaction.expiresAt.toISOString(),
      externalCustomerId: null,
      externalSubscriptionId: transaction.originalTransactionId,
      externalProductId: transaction.productId,
      billingOrderId: current.billingOrderId,
      metadata: { paymentEnvironment: transaction.environment },
      seatCount: 1,
    };
  }

  private reportRefund(
    payment: Pick<
      AppleTransaction,
      "environment" | "transactionId" | "priceMilliunits" | "currency"
    >,
    teamId: string | null,
  ) {
    return this.input.billing.reportPaymentReversalNotice({
      reason: "subscription_payment",
      provider: "apple",
      providerReference: payment.transactionId,
      teamId,
      amount: toMinorUnits(payment.priceMilliunits, payment.currency),
      currency: payment.currency,
      metadata: { paymentEnvironment: payment.environment },
    });
  }

  private async drainPending() {
    const { state, logger } = this.input;
    // Whatever does not fit stays due and is picked up by the next pass.
    const deadline = Date.now() + DRAIN_BUDGET_MS;
    for (const notification of await state.pendingNotifications(
      NOTIFICATION_BATCH,
    )) {
      if (Date.now() > deadline) return;
      try {
        await this.process(notification);
      } catch (error) {
        await this.failNotification(notification, error);
      }
    }
    for (const due of await state.dueSubscriptions(new Date(), DUE_BATCH)) {
      if (Date.now() > deadline) return;
      try {
        await this.sync(due.environment, due.originalTransactionId);
      } catch (error) {
        logger.error("Apple subscription check failed; it will be retried", {
          teamId: due.teamId,
          environment: due.environment,
          ...describe(error),
        });
        const retryAt = new Date(Date.now() + 5 * MINUTE);
        await state.withLock(
          due.environment,
          due.originalTransactionId,
          async () => {
            const latest = await state.getSubscription(
              due.environment,
              due.originalTransactionId,
            );
            // Leave it alone if another instance has succeeded since.
            if (latest?.nextCheckAt && latest.nextCheckAt < retryAt)
              await state.saveSubscription({ ...latest, nextCheckAt: retryAt });
          },
        );
      }
    }
  }

  private async process(notification: PendingAppleNotification) {
    const { store } = this.input;
    const payload = notification.payload as {
      type: string;
      environment: AppleEnvironment;
      originalTransactionId: string | null;
      transactionId: string | null;
      priceMilliunits: number | null;
      currency: string | null;
    };
    const settle = (
      status: "processed" | "ignored",
      teamId: string | null,
      code: string | null,
    ) =>
      store.updateWebhookEventState(notification.id, {
        status,
        teamId,
        processedAt: new Date().toISOString(),
        errorCode: code,
        errorMessage: code,
      });

    if (!payload.originalTransactionId || !payload.transactionId) {
      await settle("ignored", null, "APPLE_NOT_A_PURCHASE");
      return;
    }
    const result = await this.sync(
      payload.environment,
      payload.originalTransactionId,
    );
    // Also covers a refund of an earlier period, which changes no plan.
    if (payload.type === "REFUND")
      await this.reportRefund(
        { ...payload, transactionId: payload.transactionId },
        result.teamId,
      );
    if (result.outcome === "unclaimed" || result.outcome === "rejected")
      await settle(
        "ignored",
        result.teamId,
        `APPLE_PURCHASE_${result.outcome.toUpperCase()}`,
      );
    else await settle("processed", result.teamId, null);
  }

  private async failNotification(
    notification: PendingAppleNotification,
    error: unknown,
  ) {
    const { code, message } = describe(error);
    const failures = notification.attemptCount + 1;
    if (isNotFound(error) && failures >= GIVE_UP_NOT_FOUND_AFTER) {
      await this.input.store.updateWebhookEventState(notification.id, {
        status: "ignored",
        processedAt: new Date().toISOString(),
        errorCode: code,
        errorMessage: code,
      });
      return;
    }
    this.input.logger.error("Apple notification failed; it will be retried", {
      notificationId: notification.id,
      attempt: notification.attemptCount,
      code,
      error: message,
    });
    await this.input.state.failNotification(notification.id, code);
    if (failures >= ALERT_AFTER_FAILURES)
      await triggerSafely(this.input.alerts, this.input.logger, {
        alertKey: "billing:apple-notifications",
        level: "error",
        source: "billing.apple",
        title: "App Store purchases are not being applied",
        message:
          "An App Store notification keeps failing. People may have paid without getting Pro. Check the In-App Purchase key and the error code.",
        metadata: { code, failures },
      });
  }
}

function startsLater(transaction: AppleTransaction) {
  return transaction.purchasedAt.getTime() - Date.now() > CLOCK_SKEW_MS;
}

function isNotFound(error: unknown) {
  return (
    error instanceof BillingError && error.code === "APPLE_PURCHASE_NOT_FOUND"
  );
}

function describe(error: unknown) {
  return {
    code: error instanceof BillingError ? error.code : "APPLE_SYNC_FAILED",
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof BillingError && error.details?.reason
      ? { reason: String(error.details.reason) }
      : {}),
  };
}
