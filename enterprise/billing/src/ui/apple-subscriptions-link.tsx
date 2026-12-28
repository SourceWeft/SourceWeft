"use client";
import { useBillingCopy } from "./use-billing-copy";

/** Apple's own page, where a subscription is managed outside the iOS app. */
export function AppleSubscriptionsLink() {
  const { copy } = useBillingCopy();
  return (
    <a
      className="text-sm font-medium text-foreground underline underline-offset-2"
      href="https://apps.apple.com/account/subscriptions"
      rel="noopener noreferrer"
      target="_blank"
    >
      {copy.apple.manage}
    </a>
  );
}
