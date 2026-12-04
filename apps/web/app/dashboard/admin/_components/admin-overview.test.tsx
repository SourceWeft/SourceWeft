// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const metricsApi = vi.hoisted(() => ({ getAdminMetricsCore: vi.fn() }));
vi.mock("../../../../lib/admin-metrics", () => metricsApi);

import { AdminOverview } from "./admin-overview";
import {
  AdminOverviewProvider,
  type AdminOverviewState,
} from "./admin-overview-context";
import { button, click, flush, mountWithIntl, unmountAll } from "@/test/react";

let container: HTMLDivElement;
beforeEach(() => {
  // The usage numbers never arrive unless a test says so.
  metricsApi.getAdminMetricsCore
    .mockReset()
    .mockReturnValue(new Promise(() => {}));
});
afterEach(async () => {
  await unmountAll();
});

async function render(state: Partial<AdminOverviewState>) {
  const value: AdminOverviewState = {
    overview: null,
    failed: false,
    refresh: () => {},
    ...state,
  };
  ({ container } = await mountWithIntl(
    <AdminOverviewProvider value={value}>
      <AdminOverview />
    </AdminOverviewProvider>,
  ));
}

const card = (key: string) =>
  container.querySelector(`[data-testid="admin-overview-${key}"]`);

test("each work queue shows how much is waiting and leads to its section", async () => {
  await render({
    overview: {
      pending: { mcpReview: 1, skillReview: 2, skillListing: 3, reports: 0 },
      blog: { drafts: 24, published: 1 },
    },
  });
  expect(container.textContent).toContain("6 items are waiting for a decision.");
  expect(card("mcpReview")?.getAttribute("href")).toBe("/dashboard/admin/market/mcp-review");
  expect(card("mcpReview")?.textContent).toContain("1");
  expect(card("skillReview")?.textContent).toContain("5");
  expect(card("skillReview")?.textContent).toContain("2 new submissions · 3 listing decisions");
  expect(card("reports")?.textContent).toContain("0");
  expect(card("blog")?.getAttribute("href")).toBe("/dashboard/admin/blog");
  expect(card("blog")?.textContent).toContain("24 draft versions");
  expect(card("blog")?.textContent).toContain("1 published version");
});

test("nothing waiting says so", async () => {
  await render({
    overview: {
      pending: { mcpReview: 0, skillReview: 0, skillListing: 0, reports: 0 },
      blog: { drafts: 0, published: 0 },
    },
  });
  expect(container.textContent).toContain("Nothing is waiting for you.");
});

test("while the numbers load it says so; a failure offers another try", async () => {
  await render({});
  expect(container.textContent).toContain("Loading the numbers");

  await unmountAll();
  const refresh = vi.fn();
  await render({ failed: true, refresh });
  expect(container.textContent).toContain("Could not load the numbers");
  await act(async () => button("Try again")!.click());
  expect(refresh).toHaveBeenCalledTimes(1);
});

const compared = (current: number, previous: number) => ({ current, previous });

test("the headline usage numbers lead to the dashboard", async () => {
  metricsApi.getAdminMetricsCore.mockResolvedValue({
    range: { days: 30, timeZone: "UTC", from: "2026-02-16", to: "2026-03-17" },
    core: {
      dau: compared(38, 19),
      mau: compared(214, 0),
      signups: compared(132, 132),
      newConversations: compared(1284, 1000),
    },
  });
  await render({});
  await flush(3);

  expect(card("usage")).toBeNull();
  const dau = container.querySelector('[data-testid="overview-dau"]');
  expect(dau?.textContent).toContain("38");
  expect(dau?.textContent).toContain("100%");
  expect(container.textContent).toContain("1,284");
  expect(
    container.querySelector('a[href="/dashboard/admin/data/users"]'),
  ).not.toBeNull();
});

test("usage numbers that cannot be read say so, and the queues stay", async () => {
  metricsApi.getAdminMetricsCore.mockRejectedValue(new Error("down"));
  await render({
    overview: {
      pending: { mcpReview: 1, skillReview: 0, skillListing: 0, reports: 0 },
      blog: { drafts: 0, published: 0 },
    },
  });
  await flush(3);

  expect(container.textContent).toContain("Could not load the numbers.");
  expect(card("mcpReview")).not.toBeNull();
});

test("reloading the page reads the usage numbers again", async () => {
  metricsApi.getAdminMetricsCore.mockRejectedValue(new Error("down"));
  const refresh = vi.fn();
  await render({ refresh });
  await flush(3);

  await click(
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Reload the numbers"]',
    )!,
  );
  expect(refresh).toHaveBeenCalled();
  expect(metricsApi.getAdminMetricsCore).toHaveBeenCalledTimes(2);
});
