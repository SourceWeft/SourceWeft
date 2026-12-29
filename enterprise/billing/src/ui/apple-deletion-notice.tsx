"use client";
import * as React from "react";

import { isBilledByApple } from "./apple-purchases";
import { ManageSubscriptionButton } from "./apple-billing-panel";
import { AppleSubscriptionsLink } from "./apple-subscriptions-link";
import { resolveBillingTeamId } from "./billing-utils";
import { useBillingUiHost } from "./context";
import type { BillingOrg } from "./types";
import { useBillingCopy } from "./use-billing-copy";

/**
 * Beside account deletion: deleting the account does not stop Apple's billing.
 * Shown only to someone Apple will charge again. It never holds deletion up, so a failed
 * request shows nothing.
 */
export function AppleDeletionNotice() {
  const { appleOffer, authClient, billingClient } = useBillingUiHost();
  const { copy } = useBillingCopy();
  const { data: orgs } = authClient.useListOrganizations();
  const teamId = resolveBillingTeamId({ orgs: (orgs ?? []) as BillingOrg[] });
  const [billedByApple, setBilledByApple] = React.useState(false);

  React.useEffect(() => {
    if (!teamId) return;
    let left = false;
    void billingClient.getSubscription(teamId).then(
      (subscription) => {
        if (!left)
          setBilledByApple(
            isBilledByApple(subscription) && !subscription.cancelAtPeriodEnd,
          );
      },
      () => undefined,
    );
    return () => {
      left = true;
    };
  }, [billingClient, teamId]);

  if (!billedByApple) return null;
  return (
    <div className="mt-2 space-y-2 text-[13px] text-foreground" role="note">
      <p>{copy.apple.deletionNotice}</p>
      {appleOffer ? (
        <ManageSubscriptionButton
          manage={() => appleOffer.purchases.manage()}
        />
      ) : (
        <AppleSubscriptionsLink />
      )}
    </div>
  );
}
