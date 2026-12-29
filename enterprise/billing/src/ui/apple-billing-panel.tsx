"use client";
import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { toast } from "sonner";

import { formatCopy, type BillingCopy } from "../messages";
import {
  applePurchaseErrorCode,
  isBilledByApple,
  isOpenSubscription,
  type ApplePurchaseAttempt,
  type AppStoreProduct,
} from "./apple-purchases";
import {
  formatPlanName,
  isNonFreePlanFamily,
  isPersonalBillingOrg,
  resolveBillingTeamId,
} from "./billing-utils";
import {
  useBillingControls,
  useBillingUiHost,
  type AppleBillingOffer,
} from "./context";
import type {
  BillingInterval,
  BillingOrg,
  BillingSubscription,
  BillingSummary,
} from "./types";
import { useBillingCopy } from "./use-billing-copy";

/** Pauses before asking again about a payment the server has not confirmed. */
const CONFIRM_RETRY_MS = [3_000, 10_000, 30_000, 60_000, 120_000];
/** Apple tells the server about a change in its sheet a moment later. */
const AFTER_MANAGE_MS = 5_000;

type Notice = Exclude<
  keyof BillingCopy["apple"]["notices"],
  "active" | "nothingToRestore"
>;
const NOTICES: Partial<Record<ApplePurchaseAttempt, Notice>> = {
  ask_to_buy: "askToBuy",
  confirming: "confirming",
  scheduled: "scheduled",
  conflict: "conflict",
  other_account: "otherAccount",
  rejected: "rejected",
  inactive: "inactive",
};

/**
 * Billing in the iOS app. Everything sold here is sold by Apple: no price, plan
 * or link of the website may appear in it.
 */
export function AppleBillingPanel({ offer }: { offer: AppleBillingOffer }) {
  const {
    authClient,
    billingClient,
    BillingPanelSkeleton,
    OrgSwitcher,
    subscribeDashboardBillingSummaryRefresh,
  } = useBillingUiHost();
  const { copy, format } = useBillingCopy();
  const { data: orgs } = authClient.useListOrganizations();
  const { data } = authClient.useActiveOrganization();
  const activeOrg = data as BillingOrg | null | undefined;
  const isPersonal = isPersonalBillingOrg(activeOrg);
  const teamId = resolveBillingTeamId({
    activeOrg,
    orgs: (orgs ?? []) as BillingOrg[],
  });
  // By account: a late answer for one must not show up as another's.
  const [accounts, setAccounts] = React.useState<
    Record<
      string,
      | { summary: BillingSummary; subscription: BillingSubscription }
      | "failed"
      | undefined
    >
  >({});

  const load = React.useCallback(async () => {
    if (!teamId) return;
    const loaded = (current: (typeof accounts)[string]) =>
      current === "failed" ? undefined : current;
    setAccounts((all) => ({ ...all, [teamId]: loaded(all[teamId]) }));
    try {
      const [summary, subscription] = await Promise.all([
        billingClient.getSummary(teamId),
        billingClient.getSubscription(teamId),
      ]);
      setAccounts((all) => ({ ...all, [teamId]: { summary, subscription } }));
    } catch {
      setAccounts((all) => ({
        ...all,
        [teamId]: loaded(all[teamId]) ?? "failed",
      }));
    }
  }, [billingClient, teamId]);
  React.useEffect(() => void load(), [load]);
  React.useEffect(
    () => subscribeDashboardBillingSummaryRefresh(() => void load()),
    [load, subscribeDashboardBillingSummaryRefresh],
  );

  const current = teamId ? accounts[teamId] : undefined;
  if (!current) return <BillingPanelSkeleton />;

  return (
    <div className="w-full max-w-2xl">
      <div className="flex items-center justify-between gap-3 pb-5 pt-1">
        <p className="text-base font-semibold text-foreground in-data-[settings-surface=page]:hidden">
          {copy.billing.title}
        </p>
        <OrgSwitcher />
      </div>
      {current !== "failed" ? (
        <div className="space-y-5">
          <section className="rounded-lg border border-border px-4 py-4">
            <p className="text-lg font-semibold text-foreground">
              {formatCopy(copy.billing.planLabel, {
                plan: formatPlanName(
                  current.summary.planFamily,
                  isPersonal,
                  copy,
                ),
              })}
            </p>
            <PlanDetails
              isPersonal={isPersonal}
              offer={offer}
              onChanged={() => void load()}
              subscription={current.subscription}
              summary={current.summary}
            />
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4 text-sm">
              {(["credits", "pages"] as const).map((unit) => (
                <div key={unit}>
                  <dt className="text-xs text-muted-foreground">
                    {copy.common[unit]}
                  </dt>
                  <dd className="mt-0.5 font-medium text-foreground">
                    {formatCopy(copy.billing.usedOfLimit, {
                      used: format.number(
                        current.summary[unit].consumedThisCycle,
                      ),
                      limit: format.number(current.summary[unit].monthlyGrant),
                    })}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          {isPersonal ? (
            <ProPurchase
              forSale={
                !isNonFreePlanFamily(current.summary.planFamily) &&
                (!isOpenSubscription(current.subscription) ||
                  current.subscription.provider === "manual")
              }
              offer={offer}
              onChanged={() => void load()}
              paid={isNonFreePlanFamily(current.summary.planFamily)}
            />
          ) : null}
        </div>
      ) : (
        <Unavailable
          message={copy.billing.failedToLoad}
          onRetry={() => void load()}
        />
      )}
    </div>
  );
}

function PlanDetails({
  isPersonal,
  offer,
  onChanged,
  subscription,
  summary,
}: {
  isPersonal: boolean;
  offer: AppleBillingOffer;
  onChanged(): void;
  subscription: BillingSubscription;
  summary: BillingSummary;
}) {
  const { copy, format } = useBillingCopy();
  const open = isOpenSubscription(subscription);
  const paid = isNonFreePlanFamily(summary.planFamily);
  const until =
    open && paid && subscription.currentPeriodEnd
      ? formatCopy(
          subscription.cancelAtPeriodEnd
            ? copy.apple.endsOn
            : copy.apple.renewsOn,
          { date: format.date(subscription.currentPeriodEnd) },
        )
      : null;
  const lineClass = "mt-1 text-sm leading-6 text-muted-foreground";

  if (!isPersonal)
    return (
      <p className={lineClass}>
        {paid ? until : copy.apple.personalAccountOnly}
      </p>
    );
  if (isBilledByApple(subscription))
    return (
      <>
        <p className={lineClass}>
          {subscription.status === "active" ? until : copy.apple.billingRetry}
        </p>
        <ManageSubscriptionButton
          className="mt-3"
          manage={() => offer.purchases.manage()}
          onClosed={onChanged}
        />
      </>
    );
  if (paid || (open && subscription.provider !== "manual"))
    return (
      <>
        {until ? <p className={lineClass}>{until}</p> : null}
        <p className={lineClass}>{copy.apple.boughtElsewhere}</p>
      </>
    );
  return null;
}

export function ManageSubscriptionButton({
  className,
  manage,
  onClosed,
}: {
  className?: string;
  manage(): Promise<unknown>;
  onClosed?(): void;
}) {
  const { copy } = useBillingCopy();
  const [opening, setOpening] = React.useState(false);
  const [closed, setClosed] = React.useState(0);
  React.useEffect(() => {
    if (!closed || !onClosed) return;
    const timer = window.setTimeout(onClosed, AFTER_MANAGE_MS);
    return () => window.clearTimeout(timer);
    // Once per closing: a new callback must not start the wait again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closed]);
  async function handleManage() {
    setOpening(true);
    try {
      await manage();
      setClosed((count) => count + 1);
    } catch {
      toast.error(copy.apple.errors.manage);
    } finally {
      setOpening(false);
    }
  }
  return (
    <Button
      className={cn("h-11 px-4", className)}
      disabled={opening}
      onClick={() => void handleManage()}
      type="button"
      variant="outline"
    >
      {copy.apple.manage}
    </Button>
  );
}

/** The offer, and what became of a purchase, which can outlive the offer. */
function ProPurchase({
  forSale,
  offer,
  onChanged,
  paid,
}: {
  forSale: boolean;
  offer: AppleBillingOffer;
  onChanged(): void;
  paid: boolean;
}) {
  const { copy } = useBillingCopy();
  const { purchases } = offer;
  const [result, setNotice] = React.useState<Notice | null>(null);
  const [busy, setBusy] = React.useState<"buy" | "restore" | null>(null);
  const [retries, setRetries] = React.useState(0);

  const show = React.useCallback(
    (result: ApplePurchaseAttempt) => {
      if (result === "active") toast.success(copy.apple.notices.active);
      setNotice(NOTICES[result] ?? null);
    },
    [copy],
  );

  // A payment from before this page was opened may still be unconfirmed.
  React.useEffect(() => {
    let left = false;
    void purchases.settle().then(
      (result) => {
        if (!left && result === "confirming") setNotice("confirming");
      },
      () => undefined,
    );
    return () => {
      left = true;
    };
  }, [purchases]);

  // Pro can also start behind this panel: a check at launch, Apple's own word to
  // the server, or a parent's approval. What was awaited has then happened.
  const awaited = result === "confirming" || result === "askToBuy";
  const notice = paid && awaited ? null : result;
  const confirming = notice === "confirming";
  React.useEffect(() => {
    if (!confirming) return;
    const delay =
      CONFIRM_RETRY_MS[Math.min(retries, CONFIRM_RETRY_MS.length - 1)];
    const timer = window.setTimeout(() => {
      void purchases
        .settle(true)
        .catch(() => "confirming" as const)
        .then((result) => {
          if (result === "confirming") setRetries((count) => count + 1);
          // Apple's own notification may have settled it in the meantime.
          else if (result === "none") {
            setNotice(null);
            onChanged();
          } else show(result);
        });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [confirming, retries, purchases, onChanged, show]);

  async function run(
    kind: "buy" | "restore",
    attempt: () => Promise<ApplePurchaseAttempt>,
  ) {
    setBusy(kind);
    setNotice(null);
    setRetries(0);
    try {
      const result = await attempt();
      if (kind === "restore" && (result === "none" || result === "inactive"))
        toast(copy.apple.notices.nothingToRestore);
      else show(result);
    } catch (error) {
      const code = applePurchaseErrorCode(error);
      if (code === "SUBSCRIPTION_ALREADY_ACTIVE") onChanged();
      toast.error(purchaseErrorText(code, copy));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {notice ? (
        <p
          className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm leading-6 text-foreground"
          role="status"
        >
          {confirming ? (
            <Loader2 className="mt-1 size-4 shrink-0 animate-spin" />
          ) : null}
          {copy.apple.notices[notice]}
        </p>
      ) : null}
      {forSale && !confirming ? (
        <ProOffer
          busy={busy}
          offer={offer}
          onBuy={(productId) => void run("buy", () => purchases.buy(productId))}
          onRestore={() => void run("restore", () => purchases.restore())}
        />
      ) : null}
    </>
  );
}

function purchaseErrorText(code: string | null, copy: BillingCopy) {
  const { errors } = copy.apple;
  switch (code) {
    case "SUBSCRIPTION_ALREADY_ACTIVE":
      return errors.alreadyPaid;
    case "notAllowed":
      return errors.notAllowed;
    case "network":
      return errors.network;
    case "productNotFound":
    case "unavailable":
      return copy.apple.storeUnavailable;
    default:
      return errors.failed;
  }
}

function ProOffer({
  busy,
  offer,
  onBuy,
  onRestore,
}: {
  busy: "buy" | "restore" | null;
  offer: AppleBillingOffer;
  onBuy(productId: string): void;
  onRestore(): void;
}) {
  const { copy, format } = useBillingCopy();
  const controls = useBillingControls();
  const { productIds, purchases } = offer;
  const [interval, setInterval] = React.useState<BillingInterval>("yearly");
  const [products, setProducts] = React.useState<AppStoreProduct[] | null>(
    null,
  );

  const loadProducts = React.useCallback(async () => {
    setProducts(null);
    setProducts(
      await purchases
        .products([productIds.monthly, productIds.yearly])
        .catch(() => []),
    );
  }, [productIds.monthly, productIds.yearly, purchases]);
  React.useEffect(() => void loadProducts(), [loadProducts]);

  const intervals = (["monthly", "yearly"] as const).filter((candidate) =>
    products?.some((product) => product.id === productIds[candidate]),
  );
  const chosen = intervals.includes(interval) ? interval : intervals[0];
  const product =
    chosen && products?.find((item) => item.id === productIds[chosen]);

  return (
    <section
      aria-label={copy.common.planNames.individual_pro}
      className="rounded-lg border border-border px-4 py-5"
    >
      <p className="text-lg font-semibold text-foreground">
        {formatCopy(copy.billing.planLabel, {
          plan: copy.common.planNames.individual_pro,
        })}
      </p>
      <ul className="mt-3 space-y-2 text-sm text-foreground">
        {[
          formatCopy(copy.apple.creditsPerMonth, {
            count: format.number(offer.credits),
          }),
          formatCopy(copy.apple.pagesPerMonth, {
            count: format.number(offer.pages),
          }),
        ].map((feature) => (
          <li className="flex items-center gap-2" key={feature}>
            <Check className="size-4 shrink-0 text-muted-foreground" />
            {feature}
          </li>
        ))}
      </ul>

      {products === null ? (
        <p
          className="mt-5 flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <Loader2 className="size-4 animate-spin" />
          {copy.apple.loadingPrices}
        </p>
      ) : product && chosen ? (
        <>
          {intervals.length > 1 ? (
            <div
              aria-label={controls.billingPeriod}
              className="mt-5 flex rounded-lg border border-border bg-muted/40 p-0.5"
              role="group"
            >
              {intervals.map((candidate) => (
                <button
                  aria-pressed={chosen === candidate}
                  className={cn(
                    "h-10 flex-1 rounded-md text-sm transition-colors",
                    chosen === candidate
                      ? "bg-background font-medium text-foreground shadow-sm"
                      : "text-muted-foreground",
                  )}
                  disabled={busy !== null}
                  key={candidate}
                  onClick={() => setInterval(candidate)}
                  type="button"
                >
                  {controls[candidate]}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mt-5 flex flex-wrap items-baseline gap-x-2">
            <span
              className="text-3xl font-semibold tracking-tight text-foreground"
              data-testid="apple-price"
            >
              {product.displayPrice}
            </span>
            <span className="text-sm text-muted-foreground">
              {chosen === "yearly" ? copy.apple.perYear : copy.apple.perMonth}
            </span>
          </p>
          <Button
            className="mt-4 h-11 w-full text-[15px]"
            disabled={busy !== null}
            onClick={() => onBuy(product.id)}
            type="button"
          >
            {busy === "buy" ? copy.apple.purchasing : copy.apple.subscribe}
          </Button>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            {copy.apple.renewalTerms}
          </p>
        </>
      ) : (
        <Unavailable
          className="mt-5"
          message={copy.apple.storeUnavailable}
          onRetry={() => void loadProducts()}
        />
      )}

      <div className="mt-4 border-t border-border pt-2 text-sm">
        <button
          className="block min-h-11 font-medium text-foreground disabled:opacity-60"
          disabled={busy !== null}
          onClick={onRestore}
          type="button"
        >
          {busy === "restore" ? copy.apple.restoring : copy.apple.restore}
        </button>
        <div className="flex flex-wrap gap-x-5">
          <a
            className="flex min-h-11 items-center text-muted-foreground underline underline-offset-2"
            href="/terms"
          >
            {copy.apple.terms}
          </a>
          <a
            className="flex min-h-11 items-center text-muted-foreground underline underline-offset-2"
            href="/privacy"
          >
            {copy.apple.privacy}
          </a>
        </div>
      </div>
    </section>
  );
}

function Unavailable({
  className,
  message,
  onRetry,
}: {
  className?: string;
  message: string;
  onRetry(): void;
}) {
  const { copy } = useBillingCopy();
  return (
    <div className={cn("space-y-3", className)} role="alert">
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button
        className="h-11 px-4"
        onClick={onRetry}
        type="button"
        variant="outline"
      >
        {copy.apple.tryAgain}
      </Button>
    </div>
  );
}
