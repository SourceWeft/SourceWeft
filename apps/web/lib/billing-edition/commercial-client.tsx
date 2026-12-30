"use client";
// Commercial UI adapter; subject to enterprise/LICENSE.
import { useLocale, useTranslations } from "next-intl";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import {
  useApplePurchaseOffer,
  useDeploymentCapabilities,
} from "./capabilities";
import * as UI from "@sourceweft/billing/ui";
import { authClient } from "../auth-client";
import { nativeBridge } from "../native-bridge";
import { billingClient } from "../sdk";
import {
  trackBeginCheckout,
  trackCheckoutError,
  trackBillingPortalOpened,
  trackPurchase,
} from "../analytics-events";
import {
  BillingPanelSkeleton,
  UsagePanelSkeleton,
  SettingsSkeletonBlock,
} from "../../app/dashboard/_components/dashboard-settings-center-modal-skeleton";
import { OrgSwitcher } from "../../app/dashboard/_components/dashboard-settings-center/org-switcher";
import {
  dispatchDashboardBillingSummaryRefresh,
  subscribeDashboardBillingSummaryRefresh,
} from "../../app/dashboard/_components/dashboard-billing-summary-refresh";
const host = {
  authClient,
  billingClient,
  trackBeginCheckout,
  trackCheckoutError,
  trackBillingPortalOpened,
  trackPurchase,
  BillingPanelSkeleton,
  UsagePanelSkeleton,
  SettingsSkeletonBlock,
  OrgSwitcher,
  subscribeDashboardBillingSummaryRefresh,
};
/** One for the page: the launch check and the Billing panel share its state. */
const applePurchases = new UI.ApplePurchases({
  store: nativeBridge.store,
  client: billingClient,
  onRecorded: () =>
    dispatchDashboardBillingSummaryRefresh({ reason: "plan-changed" }),
});
function Provider({ children }: { children: ReactNode }) {
  const t = useTranslations("dashboardSettings.billing");
  const locale = useLocale();
  const state = useDeploymentCapabilities();
  const appleOffer = useApplePurchaseOffer();
  if (state.status === "error") return <p role="alert">{state.error}</p>;
  if (state.status === "loading")
    return <p role="status">{t("loadingBilling")}</p>;
  const capabilities = state.capabilities;
  if (!capabilities.billing.available) return <p>{t("disabled")}</p>;
  return (
    <UI.BillingUiProvider
      value={{
        ...host,
        locale,
        billingProvider: capabilities.billing.provider,
        billingTopupEnabled: capabilities.billing.topup,
        billingCheckoutEnabled: capabilities.billing.checkout,
        appleOffer: appleOffer
          ? {
              ...appleOffer,
              credits: capabilities.billing.catalog.plans.pro.credits,
              pages: capabilities.billing.catalog.plans.pro.pages,
              purchases: applePurchases,
            }
          : undefined,
      }}
    >
      {children}
    </UI.BillingUiProvider>
  );
}
export function BillingPanel() {
  return (
    <Provider>
      <UI.BillingPanel />
    </Provider>
  );
}
export function AppleDeletionNotice() {
  return (
    <Provider>
      <UI.AppleDeletionNotice />
    </Provider>
  );
}
/**
 * Reports purchases the server has not confirmed yet, at launch and whenever
 * the app comes back to the foreground: a purchase cut short, a renewal, or a
 * request a parent has approved since.
 */
export function ApplePurchaseSync() {
  useEffect(() => {
    // Whatever fails stays with StoreKit, for the next time.
    const settle = (now: boolean) =>
      void applePurchases.settle(now).catch(() => undefined);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") settle(false);
    };
    settle(true);
    document.addEventListener("visibilitychange", handleVisibility);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibility);
  }, []);
  return null;
}
export function UsagePanel() {
  return (
    <Provider>
      <UI.UsagePanel />
    </Provider>
  );
}
export function BillingSuccessClient(
  props: ComponentProps<typeof UI.BillingSuccessClient>,
) {
  return (
    <Provider>
      <UI.BillingSuccessClient {...props} />
    </Provider>
  );
}
export function BillingCheckoutClient(
  props: ComponentProps<typeof UI.BillingCheckoutClient>,
) {
  return (
    <Provider>
      <UI.BillingCheckoutClient {...props} />
    </Provider>
  );
}
export function TeamCheckoutDialog(
  props: ComponentProps<typeof UI.TeamCheckoutDialog>,
) {
  return (
    <Provider>
      <UI.TeamCheckoutDialog {...props} />
    </Provider>
  );
}
export function PricingToggle(props: ComponentProps<typeof UI.PricingToggle>) {
  return (
    <Provider>
      <UI.PricingToggle {...props} />
    </Provider>
  );
}
export function SidebarUsageSummary(
  props: ComponentProps<typeof UI.SidebarUsageSummary>,
) {
  return (
    <Provider>
      <UI.SidebarUsageSummary {...props} />
    </Provider>
  );
}
