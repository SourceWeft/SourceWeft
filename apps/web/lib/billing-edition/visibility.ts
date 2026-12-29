/**
 * Which billing tabs the settings center shows.
 *
 * Usage is a read-only account of credits and activity, shown wherever billing
 * exists. Billing is where a plan is bought, changed or managed, so it also
 * needs a host where that is possible: see `useBillingTabAllowed`.
 */
export function isSettingsTabAvailable(
  tab: string,
  billingAvailable = false,
  billingTabAllowed = true,
): boolean {
  if (tab === "billing") {
    return billingAvailable && billingTabAllowed;
  }
  if (tab === "usage") {
    return billingAvailable;
  }
  return true;
}
export function resolveSettingsTab<T extends string>(
  tab: T,
  billingAvailable = false,
  billingTabAllowed = true,
): T | "account" {
  return isSettingsTabAvailable(tab, billingAvailable, billingTabAllowed)
    ? tab
    : "account";
}
