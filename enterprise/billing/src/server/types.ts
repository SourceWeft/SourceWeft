import type {
  BillingMode,
  BillingProvider,
  BillingScope,
  PlanFamily,
} from "@sourceweft/credits-core";
import type {
  BillingCycleSource,
  BillingInterval,
  BillingOrderKind,
  BillingOrderPaymentStatus,
  BillingOrderResponse,
  BillingOrderStatus,
  SubscriptionPlanFamily,
  BillingSubscriptionStatus,
  BillingLedgerEntry,
  TopupUnitType,
} from "@sourceweft/contracts";
import type {
  PaymentReversalInput,
  PaymentReversalNotice,
} from "./payment-reversal";
import type { PlanQuota } from "./plans";

export type BillingRuntimeConfig = {
  saasEnabled: boolean;
  mode: BillingMode;
  scope: BillingScope;
  provider: BillingProvider;
  creditsEnabled: boolean;
  pagesEnabled: boolean;
  enforceLimits: boolean;
  teamBillingEnabled: boolean;
  creditUnitUsd: number;
  defaultMarkupRate: number;
  defaultPlanFamily: PlanFamily;
  /** Per-member allocation by plan; `team_standard` is one seat's worth. */
  planQuotas: Record<
    "individual_free" | "individual_pro" | "team_standard",
    PlanQuota
  >;
  reconcileEnabled: boolean;
  creem: {
    apiKey: string;
    webhookSecret: string;
    testMode: boolean;
    individualProMonthlyProductId: string;
    individualProYearlyProductId: string;
    teamStandardMonthlyProductId: string;
    teamStandardYearlyProductId: string;
    creditTopupProductId: string;
    pageTopupProductId: string;
  };
  stripe: { secretKey: string; webhookSecret: string; testMode: boolean };
  waffo: {
    merchantId: string;
    privateKey: string;
    environment: "test" | "prod";
  };
  /** Set when Pro is sold with Apple In-App Purchase, beside `provider`. */
  apple?: AppleBillingConfig | null;
  catalog: {
    individualProMonthlyAmountCents: number;
    individualProYearlyAmountCents: number;
    teamStandardMonthlyAmountCents: number;
    teamStandardYearlyAmountCents: number;
    creditTopupUnitAmount: number;
    creditTopupAmountCents: number;
    pageTopupUnitAmount: number;
    pageTopupAmountCents: number;
  };
  defaultSuccessUrl: string;
};

export type AppleBillingConfig = {
  issuerId: string;
  keyId: string;
  /** PEM text of Apple's In-App Purchase key. */
  privateKey: string;
  bundleId: string;
  appAppleId: number;
  proProductIds: { monthly: string; yearly: string };
};

export type BillingAccountState = {
  subscriptionBindingId?: string | null;
  teamId: string;
  // Per-member allocation: each account row is keyed on (teamId, userId).
  // A member's runs settle against their own row (谁问谁付, deduct own first).
  userId: string;
  planFamily: PlanFamily;
  cycleAnchorAt: string;
  cycleSource: BillingCycleSource;
  cycleStartAt: string;
  cycleEndAt: string;
  pagesLimit: number;
  pagesUsed: number;
  monthlyPagesGrant: number;
  monthlyPagesBalance: number;
  addOnPagesBalance: number;
  pagesConsumedThisCycle: number;
  monthlyCreditsGrant: number;
  monthlyCreditsBalance: number;
  addOnCreditsBalance: number;
  creditsReserved: number;
  creditsConsumedThisCycle: number;
  seatCount: number;
  spendSoftCapUsd: number | null;
  spendHardCapUsd: number | null;
  createdAt: string;
  updatedAt: string;
};

export type BillingLedgerRow = BillingLedgerEntry;

export type BillingSubscriptionState = {
  currentBindingId?: string | null;
  version?: number;
  confirmedPeriodStart?: string | null;
  confirmedPeriodEnd?: string | null;

  id: string;
  teamId: string;
  provider: BillingProvider;
  planFamily: PlanFamily;
  status: BillingSubscriptionStatus;
  billingInterval: BillingInterval;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  externalCustomerId: string | null;
  externalSubscriptionId: string | null;
  externalSubscriptionItemId: string | null;
  externalProductId: string | null;
  billingOrderId: string | null;
  cancelAtPeriodEnd: boolean;
  metadata: Record<string, unknown>;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BillingOrderState = BillingOrderResponse;

export type BillingWebhookStatus =
  "received" | "processed" | "ignored" | "failed";

export type BillingWebhookEventState = {
  id: string;
  provider: BillingProvider;
  providerEventId: string | null;
  eventType: string;
  teamId: string | null;
  externalSubscriptionId: string | null;
  status: BillingWebhookStatus;
  attemptCount: number;
  receivedAt: string;
  processedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type BillingWebhookProcessInput = {
  provider: BillingProvider;
  providerEventId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  teamId: string | null;
  externalSubscriptionId: string | null;
  metadata?: Record<string, unknown>;
  snapshot: TeamSubscriptionSnapshot | null;
  orderFulfillment?: {
    orderId: string;
    externalPaymentId?: string | null;
    externalCustomerId?: string | null;
    externalSubscriptionId?: string | null;
    externalSubscriptionItemId?: string | null;
    externalProductId?: string | null;
    currentPeriodStart?: string | null;
    currentPeriodEnd?: string | null;
    status?: BillingSubscriptionStatus;
    metadata?: Record<string, unknown>;
  } | null;
  paymentReversal?: PaymentReversalInput | null;
  reversalNotice?: PaymentReversalNotice | null;
};

export type BillingWebhookProcessOutcome =
  "processed" | "ignored" | "duplicate";

export type BillingWebhookProcessResult = {
  outcome: BillingWebhookProcessOutcome;
  webhookEvent: BillingWebhookEventState;
  reason?: string;
};

export type SubscriptionBinding = {
  id: string;
  identity: string;
  teamId: string;
  provider: BillingProvider;
  externalSubscriptionId: string | null;
  orderId: string | null;
};
export type SubscriptionOperation = {
  id: string;
  targetKey: string;
  kind: "purchase" | "seats";
  requestHash: string;
  orderId: string | null;
  status:
    | "reserved"
    | "remote_pending"
    | "awaiting_confirmation"
    | "succeeded"
    | "failed"
    | "needs_resolution";
  metadata: Record<string, unknown>;
};
export type TeamSubscriptionSnapshot = {
  currentBindingId?: string | null;
  version?: number;
  confirmedPeriodStart?: string | null;
  confirmedPeriodEnd?: string | null;
  confirmCoverage?: boolean;
  eventOccurredAt?: string;
  expectedVersion?: number;

  teamId: string;
  provider: BillingProvider;
  planFamily: PlanFamily;
  status: BillingSubscriptionStatus;
  billingInterval: BillingInterval;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  externalCustomerId: string | null;
  externalSubscriptionId: string | null;
  externalSubscriptionItemId?: string | null;
  externalProductId: string | null;
  billingOrderId?: string | null;
  cancelAtPeriodEnd: boolean;
  metadata: Record<string, unknown>;
  seatCount: number;
};

export type TeamPlanReconcileAnomaly = {
  teamId: string;
  previousPlanFamily: PlanFamily;
  expectedPlanFamily: PlanFamily;
  subscriptionStatus: BillingSubscriptionStatus;
  externalSubscriptionId: string | null;
};

export type TeamPlanReconcileResult = {
  checked: number;
  realigned: number;
  anomalies: TeamPlanReconcileAnomaly[];
};

export type BillingProviderCheckoutInput = {
  orderId: string;
  persistedOrder?: boolean;
  previousCheckoutId?: string;
  kind: BillingOrderKind;
  teamId: string | null;
  actorUserId: string;
  actorEmail: string;
  planFamily: SubscriptionPlanFamily | null;
  billingInterval: Exclude<BillingInterval, "unknown"> | null;
  quantity: number;
  unitType?: TopupUnitType | null;
  unitAmount?: number | null;
  grantedCredits?: number;
  grantedPages?: number;
  externalProductId: string;
  amountTotal?: number | null;
  currency?: string | null;
  successUrl?: string;
  cancelUrl?: string;
  metadata?: Record<string, unknown>;
};

export type BillingProviderCheckoutResult = {
  externalProductId?: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
  provider: BillingProvider;
  checkoutUrl: string;
  externalCheckoutId: string | null;
  externalCustomerId: string | null;
};

export type BillingProviderPortalInput = {
  teamId: string;
  actorUserId: string;
  externalCustomerId?: string | null;
  externalSubscriptionId?: string | null;
};

export type BillingProviderPortalResult = {
  provider: BillingProvider;
  portalUrl: string | null;
};

export type BillingProviderUpdateSeatsInput = {
  teamId: string;
  actorUserId?: string | null;
  externalSubscriptionId: string;
  externalProductId?: string | null;
  seatCount: number;
  updateBehavior:
    "proration-charge-immediately" | "proration-charge" | "proration-none";
};

export type BillingProviderUpdateSeatsResult = {
  provider: BillingProvider;
  seatCount: number;
};

export type BillingProviderAdapter = {
  readonly checkoutRetryWindowMs?: number;
  checkoutMetadata?(): Promise<Record<string, unknown>>;

  inspectCheckout?(
    order: BillingOrderState,
  ): Promise<"open" | "expired" | "paid" | "unknown">;

  getCheckoutScope?(): Promise<string>;
  createCheckout(
    input: BillingProviderCheckoutInput,
  ): Promise<BillingProviderCheckoutResult>;
  createPortal(
    input: BillingProviderPortalInput,
  ): Promise<BillingProviderPortalResult>;
  updateSubscriptionSeats(
    input: BillingProviderUpdateSeatsInput,
  ): Promise<BillingProviderUpdateSeatsResult>;
};
