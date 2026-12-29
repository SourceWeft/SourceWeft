// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AppleDeletionNotice } from "../src/ui/apple-deletion-notice";
import type { ApplePurchases } from "../src/ui/apple-purchases";
import { BillingPanel } from "../src/ui/billing-panel";
import { BillingUiProvider, type BillingUiHost } from "../src/ui/context";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const productIds = { monthly: "pro.monthly", yearly: "pro.yearly" };
const PRODUCTS = [
  { id: "pro.monthly", displayPrice: "¥68.00" },
  { id: "pro.yearly", displayPrice: "¥698.00" },
];
const free = {
  provider: "none",
  status: "inactive",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  externalSubscriptionId: null,
};
const apple = {
  ...free,
  provider: "apple",
  status: "active",
  currentPeriodEnd: "2027-01-15T12:00:00.000Z",
  externalSubscriptionId: "1000",
};
const summary = (planFamily: string) => ({
  planFamily,
  cycleSource: "free_account",
  cycleStartAt: "2026-12-01T12:00:00.000Z",
  cycleEndAt: "2027-01-01T12:00:00.000Z",
  credits: { consumedThisCycle: 12, monthlyGrant: 3000, available: 2988 },
  pages: { consumedThisCycle: 3, monthlyGrant: 300, available: 297 },
  seats: { used: 1, limit: 1, remaining: 0 },
});

let root: Root | null = null;
beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function makePurchases() {
  return {
    products: vi.fn(async () => PRODUCTS),
    buy: vi.fn(async () => "active"),
    restore: vi.fn(async () => "none"),
    manage: vi.fn(async () => undefined),
    settle: vi.fn(async () => "none"),
  };
}

async function render(input: {
  plan?: string;
  subscription?: object;
  team?: boolean;
  purchases?: ReturnType<typeof makePurchases>;
  /** Leave out for the website and the desktop app. */
  inIosApp?: boolean;
  node?: React.ReactNode;
}) {
  const purchases = input.purchases ?? makePurchases();
  const account = {
    summary: summary(input.plan ?? "individual_free"),
    subscription: input.subscription ?? free,
  };
  const org = {
    id: "org-1",
    name: input.team ? "Acme" : "Ada",
    metadata: { sourceweft: { kind: input.team ? "team" : "personal" } },
  };
  const active = { org };
  let refresh = () => {};
  const createPricingCheckout = vi.fn();
  const host = {
    locale: "en",
    authClient: {
      useActiveOrganization: () => ({ data: active.org }),
      useListOrganizations: () => ({ data: [org] }),
      getSession: async () => ({ data: null }),
    },
    billingClient: {
      getSummary: async () => account.summary,
      getSubscription: async () => account.subscription,
      createPricingCheckout,
    },
    billingCheckoutEnabled: input.inIosApp === false,
    appleOffer:
      input.inIosApp === false
        ? undefined
        : {
            productIds,
            credits: 8000,
            pages: 6000,
            purchases: purchases as unknown as ApplePurchases,
          },
    OrgSwitcher: () => null,
    BillingPanelSkeleton: () => <p>skeleton</p>,
    UsagePanelSkeleton: () => null,
    SettingsSkeletonBlock: () => null,
    subscribeDashboardBillingSummaryRefresh: (listener: () => void) => {
      refresh = listener;
      return () => {};
    },
  } as unknown as BillingUiHost;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const draw = () =>
    act(async () =>
      root!.render(
        <BillingUiProvider value={{ ...host }}>
          {input.node ?? <BillingPanel />}
        </BillingUiProvider>,
      ),
    );
  await draw();
  return {
    purchases,
    account,
    refresh: () => act(async () => refresh()),
    switchTo: async (id: string, kind: "team" | "personal") => {
      active.org = { id, name: id, metadata: { sourceweft: { kind } } };
      await draw();
    },
    text: () => container.textContent ?? "",
    price: () =>
      container.querySelector('[data-testid="apple-price"]')?.textContent,
    links: () =>
      [...container.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    find: (label: string) =>
      [...container.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      ),
    async click(label: string) {
      const button = this.find(label);
      if (!button) throw new Error(`No button "${label}"`);
      await act(async () => button.click());
    },
  };
}

test("Free: Apple's own price, what Pro includes, renewal terms, restore and legal links", async () => {
  const view = await render({});
  expect(view.text()).toContain("Free plan");
  expect(view.text()).toContain("8,000 credits a month");
  expect(view.text()).toContain("6,000 pages a month");
  expect(view.text()).toContain("renews automatically until you cancel");
  expect(view.price()).toBe("¥698.00");
  expect(view.text()).toContain("per year");
  await view.click("Monthly");
  expect(view.price()).toBe("¥68.00");
  expect(view.text()).toContain("per month");
  expect(view.find("Restore purchases")).toBeDefined();
  // No web price and no way out to the website's checkout.
  expect(view.text()).not.toContain("$");
  expect(view.links()).toEqual(["/terms", "/privacy"]);
});

test("Subscribe buys the chosen period and shows Pro once the account has it", async () => {
  const view = await render({});
  await view.click("Monthly");
  view.purchases.buy.mockImplementationOnce(async () => {
    view.account.summary = summary("individual_pro");
    view.account.subscription = apple;
    return "active";
  });
  await view.click("Subscribe");
  expect(view.purchases.buy).toHaveBeenCalledWith("pro.monthly");
  expect(toast.success).toHaveBeenCalledWith("Pro is active.");
  await view.refresh();
  expect(view.text()).toContain("Pro plan");
  expect(view.text()).toContain("Renews on");
  expect(view.find("Subscribe")).toBeUndefined();
});

test("cancelling in Apple's sheet shows nothing", async () => {
  const view = await render({});
  const before = view.text();
  view.purchases.buy.mockResolvedValueOnce("cancelled");
  await view.click("Subscribe");
  expect(view.text()).toBe(before);
  expect(toast).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

test.each([
  ["ask_to_buy", "If it is approved, Pro starts by itself."],
  ["conflict", "already has another paid plan"],
  ["other_account", "belongs to another SourceWeft account"],
  ["rejected", "could not be verified"],
  ["scheduled", "when the new period begins"],
])("a purchase that ends as %s says so", async (result, text) => {
  const view = await render({});
  view.purchases.buy.mockResolvedValueOnce(result);
  await view.click("Subscribe");
  expect(view.text()).toContain(text);
});

test.each([
  ["notAllowed", "not allowed on this device"],
  ["network", "could not be reached"],
  ["productNotFound", "not available right now"],
  ["SUBSCRIPTION_ALREADY_ACTIVE", "already has a paid plan"],
  ["somethingNew", "request failed"],
])("error %s is explained without its raw text", async (code, text) => {
  const view = await render({});
  view.purchases.buy.mockRejectedValueOnce({ code, message: "raw detail" });
  await view.click("Subscribe");
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(text));
  expect(view.find("Subscribe")?.disabled).toBe(false);
});

test("a payment being confirmed hides the offer, is asked about again, and then settles", async () => {
  vi.useFakeTimers();
  const view = await render({});
  view.purchases.buy.mockResolvedValueOnce("confirming");
  await view.click("Subscribe");
  expect(view.text()).toContain("Confirming your purchase with Apple");
  // Nobody should pay twice while waiting.
  expect(view.find("Subscribe")).toBeUndefined();
  view.purchases.settle.mockRejectedValueOnce(new Error("offline"));
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(view.text()).toContain("Confirming your purchase");
  view.purchases.settle.mockResolvedValueOnce("active");
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(view.text()).not.toContain("Confirming your purchase");
  expect(toast.success).toHaveBeenCalledWith("Pro is active.");
});

test("a payment left from an earlier visit is shown when the page opens", async () => {
  const purchases = makePurchases();
  purchases.settle.mockResolvedValue("confirming");
  const view = await render({ purchases });
  expect(view.text()).toContain("Confirming your purchase");
  expect(view.find("Subscribe")).toBeUndefined();
});

test("without products there is no price at all, and Try again loads them", async () => {
  const purchases = makePurchases();
  purchases.products.mockRejectedValueOnce({ code: "network" });
  const view = await render({ purchases });
  expect(view.text()).toContain("The App Store is not available right now.");
  expect(view.price()).toBeUndefined();
  expect(view.find("Subscribe")).toBeUndefined();
  await view.click("Try again");
  expect(view.price()).toBe("¥698.00");
});

test("restoring with nothing to restore says so", async () => {
  const view = await render({});
  await view.click("Restore purchases");
  expect(toast).toHaveBeenCalledWith(
    "No active Pro subscription was found for your Apple Account.",
  );
});

test("Pro through Apple: renewal or end date and Apple's own management sheet", async () => {
  const view = await render({ plan: "individual_pro", subscription: apple });
  expect(view.text()).toContain("Renews on Jan 15, 2027");
  await view.click("Manage subscription");
  expect(view.purchases.manage).toHaveBeenCalledOnce();
  expect(view.find("Subscribe")).toBeUndefined();
  view.account.subscription = { ...apple, cancelAtPeriodEnd: true };
  await view.refresh();
  expect(view.text()).toContain("Ends on Jan 15, 2027");
});

test("a failed renewal points at Apple and offers no second purchase", async () => {
  const view = await render({ subscription: { ...apple, status: "unpaid" } });
  expect(view.text()).toContain("Apple could not renew your plan");
  expect(view.find("Manage subscription")).toBeDefined();
  expect(view.find("Subscribe")).toBeUndefined();
});

test("Pro bought elsewhere: plan and date, no price, no link, no management", async () => {
  const view = await render({
    plan: "individual_pro",
    subscription: { ...apple, provider: "creem" },
  });
  expect(view.text()).toContain("This plan was not bought in the App Store.");
  expect(view.text()).toContain("Renews on Jan 15, 2027");
  expect(view.links()).toEqual([]);
  expect(view.find("Manage subscription")).toBeUndefined();
  expect(view.find("Subscribe")).toBeUndefined();
});

test("Pro can be bought again after it ended", async () => {
  for (const subscription of [
    { ...apple, status: "expired" },
    { ...apple, provider: "manual" },
  ]) {
    const view = await render({ subscription });
    expect(view.find("Subscribe")).toBeDefined();
    expect(view.text()).not.toContain("not bought in the App Store");
    await act(async () => root?.unmount());
  }
});

test("a team shows its usage and sells nothing", async () => {
  const view = await render({
    team: true,
    plan: "team_standard",
    subscription: { ...apple, provider: "creem" },
  });
  expect(view.text()).toContain("Team plan");
  expect(view.text()).toContain("12 / 3,000");
  expect(view.find("Subscribe")).toBeUndefined();
  expect(view.find("Restore purchases")).toBeUndefined();
  expect(view.links()).toEqual([]);
});

test("on the website, someone who pays Apple is sent to Apple, not to the portal", async () => {
  const view = await render({
    inIosApp: false,
    plan: "individual_pro",
    subscription: apple,
  });
  expect(view.text()).toContain("Billed by Apple");
  expect(view.links()).toContain(
    "https://apps.apple.com/account/subscriptions",
  );
  expect(view.find("Manage billing")).toBeUndefined();
});

test("account deletion warns only someone who pays Apple", async () => {
  const node = <AppleDeletionNotice />;
  const none = await render({ node });
  expect(none.text()).toBe("");
  await act(async () => root?.unmount());
  const inApp = await render({ node, subscription: apple });
  expect(inApp.text()).toContain("does not cancel that subscription");
  await inApp.click("Manage subscription");
  expect(inApp.purchases.manage).toHaveBeenCalledOnce();
  await act(async () => root?.unmount());
  const onWeb = await render({ node, subscription: apple, inIosApp: false });
  expect(onWeb.links()).toEqual([
    "https://apps.apple.com/account/subscriptions",
  ]);
});

test.each(["confirming", "ask_to_buy"])(
  "Pro starting in the background clears the %s notice",
  async (result) => {
    const view = await render({});
    view.purchases.buy.mockResolvedValueOnce(result);
    await view.click("Subscribe");
    expect(view.text()).toMatch(/Confirming your purchase|request was sent/);
    view.account.summary = summary("individual_pro");
    view.account.subscription = apple;
    await view.refresh();
    expect(view.text()).toContain("Pro plan");
    expect(view.text()).not.toMatch(
      /Confirming your purchase|request was sent/,
    );
  },
);

test("a payment is asked about for as long as the page is open", async () => {
  vi.useFakeTimers();
  const purchases = makePurchases();
  purchases.settle.mockResolvedValue("confirming");
  await render({ purchases });
  await act(async () => vi.advanceTimersByTimeAsync(230_000));
  const asked = purchases.settle.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(240_000));
  expect(purchases.settle.mock.calls.length).toBeGreaterThan(asked);
});

test("switching account right after Apple's sheet closes never leaves the page loading", async () => {
  vi.useFakeTimers();
  const view = await render({ plan: "individual_pro", subscription: apple });
  await view.click("Manage subscription");
  view.account.summary = summary("team_standard");
  await view.switchTo("org-2", "team");
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(view.text()).toContain("Team plan");
  expect(view.text()).not.toContain("skeleton");
});

test("someone who already cancelled at Apple gets no deletion warning", async () => {
  const view = await render({
    node: <AppleDeletionNotice />,
    subscription: { ...apple, cancelAtPeriodEnd: true },
  });
  expect(view.text()).toBe("");
});
