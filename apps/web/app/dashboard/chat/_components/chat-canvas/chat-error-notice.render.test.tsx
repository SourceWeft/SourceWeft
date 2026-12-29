// @vitest-environment jsdom

import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import { ChatErrorNotice, OUT_OF_CREDITS_CODE } from "./chat-error-notice";

const host = vi.hoisted(() => ({ billing: true, purchases: true }));
vi.mock("@/lib/billing-edition/capabilities", () => ({
  useBillingAvailable: () => host.billing,
}));
vi.mock("@/lib/native-host", () => ({
  usePurchasesAllowed: () => host.purchases,
}));

afterEach(async () => {
  await unmountAll();
  host.billing = true;
  host.purchases = true;
});

const refusal = {
  title: "Message failed",
  code: OUT_OF_CREDITS_CODE,
  message:
    "Billing admission denied (insufficient_credits); available credits: 0",
};

test("a run refused for credits says so and links to billing", async () => {
  const { container } = await mountWithIntl(
    createElement(ChatErrorNotice, refusal),
  );
  const text = container.querySelector('[role="alert"]')?.textContent ?? "";
  assert.match(text, /You are out of credits/);
  assert.doesNotMatch(text, /admission|available credits/);
  assert.doesNotMatch(text, new RegExp(OUT_OF_CREDITS_CODE));
  const link = container.querySelector("a[data-chat-billing]");
  assert.equal(link?.getAttribute("href"), "/dashboard/billing");
  assert.equal(link?.textContent, "Upgrade or add credits");
});

test("the billing link is left out where billing or purchases are not offered", async () => {
  for (const [billing, purchases] of [
    [false, true],
    [true, false],
  ] as const) {
    host.billing = billing;
    host.purchases = purchases;
    const { container } = await mountWithIntl(
      createElement(ChatErrorNotice, refusal),
    );
    assert.match(container.textContent ?? "", /You are out of credits/);
    assert.equal(container.querySelector("a[data-chat-billing]"), null);
    await unmountAll();
  }
});

test("any other failure keeps its message and code, with no billing link", async () => {
  const { container } = await mountWithIntl(
    createElement(ChatErrorNotice, {
      code: "MODEL_CONFIG_MISSING",
      message: "Image model is unavailable",
    }),
  );
  assert.match(container.textContent ?? "", /Image model is unavailable/);
  assert.match(container.textContent ?? "", /MODEL_CONFIG_MISSING/);
  assert.equal(container.querySelector("a[data-chat-billing]"), null);
});
