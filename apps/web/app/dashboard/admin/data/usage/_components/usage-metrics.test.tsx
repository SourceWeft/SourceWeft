// @vitest-environment jsdom
import type { AdminMetricsUsageResponse } from "@sourceweft/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getAdminUsageMetrics: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: "" }));

vi.mock("../../../../../../lib/admin-metrics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../../../lib/admin-metrics")
  >()),
  getAdminUsageMetrics: api.getAdminUsageMetrics,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/admin/data/usage",
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
// jsdom draws no canvas.
vi.mock("../../_components/trend-chart", () => ({
  TrendChart: ({ title }: { title: string }) => <p>chart: {title}</p>,
}));

import { UsageMetrics } from "./usage-metrics";
import { flush, mountWithIntl, unmountAll } from "@/test/react";

const compared = (current: number, previous: number) => ({ current, previous });

const group = {
  calls: 40,
  costUsd: 7.5,
  failedShare: 0.05,
  missingCostCalls: 2,
  p50LatencyMs: 1200,
  p95LatencyMs: null,
  inputTokens: 1_500_000,
  outputTokens: 900,
};

const metrics: AdminMetricsUsageResponse = {
  range: { days: 30, timeZone: "UTC", from: "2026-02-16", to: "2026-03-17" },
  totals: {
    costUsd: compared(10, 5),
    calls: compared(200, 100),
    failedShare: { current: 0.05, previous: 0.1 },
    missingCostCalls: compared(3, 0),
    inputTokens: compared(2_000_000, 1_000_000),
    outputTokens: compared(5000, 0),
    byokCalls: compared(12, 0),
  },
  costBasis: {
    reportedUsd: 6,
    estimatedUsd: 3,
    unconfirmedUsd: 1,
    pendingCalls: 4,
    reconcileFailedCalls: 1,
  },
  daily: [{ date: "2026-03-17", costUsd: 0.0123, calls: 9, failedCalls: 1 }],
  providers: [{ ...group, provider: "openrouter" }],
  models: [{ ...group, provider: "openrouter", model: null }],
  otherModels: { models: 2, calls: 5, costUsd: 0.25 },
  operations: [{ ...group, operation: "chat.stream" }],
  users: [
    {
      userId: "user_1",
      name: "Ada",
      email: "ada@example.test",
      calls: 30,
      costUsd: 6,
    },
    { userId: null, name: null, email: null, calls: 5, costUsd: 1 },
    { userId: "gone", name: null, email: null, calls: 1, costUsd: 0.5 },
  ],
  billing: {
    mode: "shadow",
    credits: {
      total: compared(120, 60),
      byFeature: [{ feature: "chat", current: 120, previous: 60 }],
    },
    pages: { total: compared(0, 0), byFeature: [] },
  },
};

let container: HTMLDivElement;
beforeEach(() => {
  navigation.search = "";
  api.getAdminUsageMetrics.mockReset().mockResolvedValue(metrics);
});
afterEach(async () => {
  await unmountAll();
});

async function render() {
  ({ container } = await mountWithIntl(<UsageMetrics />));
  await flush(3);
}

const text = (id: string) =>
  container.querySelector(`[data-testid="${id}"]`)!.textContent;

test("cost, calls and what is missing are shown with what is not covered", async () => {
  await render();

  expect(api.getAdminUsageMetrics).toHaveBeenCalledWith(30);
  expect(container.textContent).toContain("administrators included");
  expect(container.querySelector('[role="note"]')!.textContent).toContain(
    "not a supplier's invoice",
  );
  expect(text("usage-cost")).toContain("$10.00");
  expect(text("usage-cost")).toContain("100%");
  expect(text("usage-calls")).toContain("12 on users' own keys");
  expect(text("usage-missing")).toContain("3");
  expect(text("usage-basis")).toContain("$6.00 · 60%");
});

test("breakdowns name what was not recorded and keep small sums legible", async () => {
  await render();

  expect(text("usage-providers")).toContain("openrouter");
  expect(text("usage-providers")).toContain("$7.50");
  expect(text("usage-providers")).toContain("75%");
  expect(text("usage-providers")).toContain("1.2s");
  expect(text("usage-providers")).toContain("1.5M");
  expect(text("usage-models")).toContain("Not recorded · openrouter");
  expect(text("usage-models")).toContain("2 more models, 5 calls, $0.25");
  expect(container.textContent).toContain("$0.0123");
});

test("a known user links to their page; others are named for what they are", async () => {
  await render();

  const link = container.querySelector(
    '[data-testid="usage-users"] a',
  ) as HTMLAnchorElement;
  expect(link.textContent).toBe("ada@example.test");
  expect(link.getAttribute("href")).toBe("/dashboard/admin/users/user_1");
  expect(text("usage-users")).toContain("No user recorded");
  expect(text("usage-users")).toContain("Deleted user gone");
});

test("metering is shown with its mode, or said to be absent", async () => {
  await render();
  expect(container.textContent).toContain("shadow mode");
  expect(text("usage-credits")).toContain("120");

  await unmountAll();
  api.getAdminUsageMetrics.mockResolvedValue({ ...metrics, billing: null });
  await render();
  expect(container.textContent).toContain(
    "This deployment does not record credits or pages.",
  );
  expect(container.querySelector('[data-testid="usage-credits"]')).toBeNull();
});
