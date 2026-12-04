// @vitest-environment jsdom
import type { AdminMetricsUsersResponse } from "@sourceweft/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getAdminUserMetrics: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: "" }));

vi.mock("../../../../../../lib/admin-metrics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../../../lib/admin-metrics")
  >()),
  getAdminUserMetrics: api.getAdminUserMetrics,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/admin/data/users",
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
// jsdom draws no canvas.
vi.mock("../../_components/trend-chart", () => ({
  TrendChart: ({ title }: { title: string }) => <p>chart: {title}</p>,
}));

import { UsersMetrics } from "./users-metrics";
import { button, click, flush, mountWithIntl, unmountAll } from "@/test/react";

const compared = (current: number, previous: number) => ({ current, previous });
const rate = (current: number | null, previous: number | null) => ({
  current,
  previous,
});

const metrics: AdminMetricsUsersResponse = {
  range: { days: 30, timeZone: "UTC", from: "2026-02-16", to: "2026-03-17" },
  core: {
    dau: compared(38, 19),
    wau: compared(96, 0),
    mau: compared(214, 200),
    stickiness: rate(0.164, 0.175),
    longTerm: compared(41, 36),
    signups: compared(100, 90),
    verifiedSignups: 87,
    newConversations: compared(200, 100),
    multiTurnConversations: compared(90, 40),
    multiTurnShare: rate(0.45, 0.4),
  },
  daily: [
    {
      date: "2026-03-17",
      dau: 38,
      newUserDau: 9,
      wau: 96,
      mau: 214,
      longTerm: 41,
      newConversations: 12,
      multiTurnConversations: 5,
    },
  ],
  segments: {
    total: 1000,
    longTerm: 41,
    new: 78,
    returning: 19,
    occasional: 76,
    dormant: 500,
    never: 286,
  },
  activation: {
    signups: 100,
    verified: 87,
    firstMessage: 70,
    multiTurn: 43,
    returned: 26,
  },
  retention: [
    {
      weekStart: "2026-02-23",
      size: 50,
      retained: [20, null, null, null, null, null, null, null],
    },
  ],
  conversations: {
    active: compared(300, 250),
    turns: compared(900, 800),
    singleTurn: compared(110, 60),
    multiTurn: compared(90, 40),
    deep: compared(30, 10),
    averageTurns: rate(3.14, 3),
    medianTurns: 1,
    perActiveUser: rate(0.9, null),
  },
  turnDistribution: {
    one: 110,
    two: 40,
    threeToFour: 20,
    fiveToNine: 20,
    tenOrMore: 10,
  },
  other: {
    sources: compared(8, 4),
    artifacts: compared(3, 3),
    runFailureRate: rate(0.023, 0.029),
    automatedConversations: compared(2, 0),
  },
};

let container: HTMLDivElement;
beforeEach(() => {
  navigation.search = "";
  navigation.replace.mockReset();
  api.getAdminUserMetrics.mockReset().mockResolvedValue(metrics);
});
afterEach(async () => {
  await unmountAll();
});

async function render() {
  ({ container } = await mountWithIntl(<UsersMetrics />));
  await flush(3);
}

const byTestId = (id: string) =>
  container.querySelector(`[data-testid="${id}"]`)!;

test("the default range shows the numbers and how they changed", async () => {
  await render();

  expect(api.getAdminUserMetrics).toHaveBeenCalledWith(30);
  expect(container.textContent).toContain("2026-02-16 to 2026-03-17 · UTC");
  expect(byTestId("metric-dau").textContent).toContain("38");
  expect(byTestId("metric-dau").textContent).toContain("100%");
  // Percentage points, for a ratio.
  expect(byTestId("metric-multi-turn-share").textContent).toContain("45%");
  expect(byTestId("metric-multi-turn-share").textContent).toContain("5 pts");
  expect(byTestId("metric-segments").textContent).toContain("500 · 50%");
  expect(byTestId("metric-activation").textContent).toContain("70 · 70%");
  expect(byTestId("metric-distribution").textContent).toContain("110 · 55%");
});

test("retention writes finished weeks as shares and leaves the rest blank", async () => {
  await render();

  const cells = [
    ...byTestId("metric-retention").querySelectorAll("tbody td"),
  ].map((cell) => cell.textContent);
  expect(cells).toEqual([
    "2026-02-23",
    "50",
    "40%",
    ...Array<string>(7).fill("—"),
  ]);
});

test("the range comes from the address and choosing one rewrites it", async () => {
  navigation.search = "days=7";
  await render();
  expect(api.getAdminUserMetrics).toHaveBeenCalledWith(7);

  await click(button("90 days", container));
  expect(navigation.replace).toHaveBeenCalledWith(
    "/dashboard/admin/data/users?days=90",
    { scroll: false },
  );
  await click(button("30 days", container));
  expect(navigation.replace).toHaveBeenLastCalledWith(
    "/dashboard/admin/data/users",
    { scroll: false },
  );
});

test("a failed load can be tried again", async () => {
  api.getAdminUserMetrics.mockRejectedValueOnce(new Error("down"));
  await render();
  expect(container.textContent).toContain("Could not load the numbers.");

  await click(button("Try again", container));
  await flush(3);
  expect(byTestId("metric-dau").textContent).toContain("38");
});
