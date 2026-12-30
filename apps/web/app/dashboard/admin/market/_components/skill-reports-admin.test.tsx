// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  listSkillReports: vi.fn(),
  resolveSkillReport: vi.fn(),
}));
vi.mock("../../../../../lib/skill-reports", () => api);

/** The address bar: `replace` changes it and re-renders whoever reads it. */
const address = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    search: "",
    set(search: string) {
      state.search = search;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return state;
});
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    usePathname: () => "/dashboard/admin/market/reports",
    useRouter: () => router,
    useSearchParams: () => {
      const search = useSyncExternalStore(
        address.subscribe,
        () => address.search,
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

import { reportActions, SkillReportsAdmin } from "./skill-reports-admin";
import {
  button,
  click as clickNode,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
} from "@/test/react";

let container: HTMLDivElement;
beforeEach(() => {
  address.search = "";
  commitAtOnce();
});
afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
});

const report = (overrides: Record<string, unknown> = {}) => ({
  id: "rep_1",
  reason: "copyright",
  details: "Copied from acme/pdf",
  status: "open",
  createdAt: "2026-09-22T00:00:00.000Z",
  resolution: null,
  resolvedBy: null,
  resolvedAt: null,
  skill: {
    id: "skill_1",
    slug: "gh-acme-skills-pdf",
    displayName: "PDF tools",
    visibility: "public",
    listingHold: false,
  },
  review: null,
  reporter: {
    userId: null,
    displayName: "anonymous",
    contactEmail: "owner@example.com",
    accountEmail: null,
  },
  otherOpenReports: 2,
  ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function page(
  items: unknown[],
  over: { total?: number; page?: number; pageSize?: number } = {},
) {
  return { items, total: items.length, page: 1, pageSize: 20, ...over };
}

/** `replace` commits at once, as it does in the other admin list tests. */
function commitAtOnce() {
  router.replace.mockImplementation((url: string) =>
    address.set(url.split("?")[1] ?? ""),
  );
}

async function render(search = "") {
  address.search = search;
  ({ container } = await mountWithIntl(<SkillReportsAdmin />));
  await flush(3);
}

async function click(label: string) {
  await clickNode(button(label));
  await flush(3);
}

const views = () => api.listSkillReports.mock.calls.map(([view]) => view);
const cards = () => [
  ...container.querySelectorAll('[data-testid="skill-report-item"]'),
];
const pageButton = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const dismissed = report({
  id: "rep_3",
  status: "dismissed",
  resolution: "Fine",
  resolvedBy: "admin_1",
});

test("an open report shows the skill, reason, details, reporter and other open reports", async () => {
  api.listSkillReports.mockResolvedValue(page([report()]));
  await render();
  expect(views()).toEqual([{ status: "open", page: 1, pageSize: 20 }]);
  const item = container.querySelector('[data-testid="skill-report-item"]')!;
  expect(item.querySelector("a")?.getAttribute("href")).toBe(
    "/dashboard/skills/gh-acme-skills-pdf",
  );
  expect(item.textContent).toContain("PDF tools");
  expect(item.textContent).toContain("Copyright or license violation");
  expect(item.textContent).toContain("Copied from acme/pdf");
  expect(item.textContent).toContain("anonymous");
  expect(item.textContent).toContain("owner@example.com");
  expect(item.textContent).toContain("2 other open reports on this skill");
  // A report about the skill cannot hide a review.
  expect(button("Hide review")).toBeUndefined();
  expect(button("Dismiss")).toBeDefined();
});

test("a review report shows the excerpt and offers hiding it", async () => {
  api.listSkillReports.mockResolvedValue(
    page([
      report({
        review: {
          id: "rev_1",
          rating: 1,
          excerpt: "Scam, do not use",
          status: "visible",
        },
        reporter: {
          userId: "user_1",
          displayName: "Ada",
          contactEmail: null,
          accountEmail: "ada@example.com",
        },
      }),
    ]),
  );
  await render();
  expect(
    container.querySelector('[data-testid="skill-report-review"]')?.textContent,
  ).toContain("Scam, do not use");
  expect(container.textContent).toContain("Ada");
  expect(container.textContent).toContain("ada@example.com");
  expect(button("Hide review")).toBeDefined();
});

test("dismiss resolves at once with the note and same-target option, then reloads", async () => {
  api.listSkillReports
    .mockResolvedValueOnce(page([report()]))
    .mockResolvedValueOnce(page([]));
  api.resolveSkillReport.mockResolvedValue({
    reportId: "rep_1",
    status: "dismissed",
    action: "dismiss",
    resolvedReportIds: ["rep_1", "rep_2"],
  });
  await render();
  const note = container.querySelector("textarea")!;
  const checkbox = container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )!;
  await act(async () => {
    typeInto(note, "Not a copy");
    checkbox.click();
  });
  await click("Dismiss");
  expect(api.resolveSkillReport).toHaveBeenCalledWith("rep_1", {
    action: "dismiss",
    resolution: "Not a copy",
    alsoResolveSameTarget: true,
  });
  expect(api.listSkillReports).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("Resolved 2 reports.");
  expect(container.textContent).toContain("No open reports.");
});

test("a destructive action asks first, and can be cancelled", async () => {
  api.listSkillReports.mockResolvedValue(page([report()]));
  api.resolveSkillReport.mockResolvedValue({
    reportId: "rep_1",
    status: "actioned",
    action: "withdraw_skill",
    resolvedReportIds: ["rep_1"],
  });
  await render();
  await click("Withdraw skill");
  expect(api.resolveSkillReport).not.toHaveBeenCalled();
  expect(
    container.querySelector('[role="alertdialog"]')?.textContent,
  ).toContain("Withdraw this skill from the public market?");
  await click("Cancel");
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();

  await click("Revoke current version");
  await click("Confirm");
  expect(api.resolveSkillReport).toHaveBeenCalledWith("rep_1", {
    action: "revoke_version",
    resolution: "",
    alsoResolveSameTarget: false,
  });
});

test("a failed resolution stays on the report with the error", async () => {
  api.listSkillReports.mockResolvedValue(page([report()]));
  api.resolveSkillReport.mockRejectedValue(new Error("Skill is gone"));
  await render();
  await click("Mark handled");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Skill is gone",
  );
  expect(api.listSkillReports).toHaveBeenCalledTimes(1);
});

test("the page, size and status come from the address", async () => {
  api.listSkillReports.mockResolvedValue(
    page([dismissed], { total: 120, page: 2, pageSize: 50 }),
  );
  await render("page=2&size=50&status=dismissed");

  expect(views()).toEqual([{ status: "dismissed", page: 2, pageSize: 50 }]);
  expect(button("Dismissed").getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain("51–51 of 120");
  expect(container.textContent).toContain("Fine");
  // A closed report offers no actions.
  expect(button("Dismiss")).toBeUndefined();
  expect(button("Load more")).toBeUndefined();
});

test("a status change shows loading, then that status from page 1", async () => {
  const next = deferred<unknown>();
  api.listSkillReports
    .mockResolvedValueOnce(page([report()], { total: 60, page: 2 }))
    .mockReturnValue(next.promise);
  await render("page=2");

  await click("Dismissed");
  expect(address.search).toBe("status=dismissed");
  expect(views().at(-1)).toEqual({
    status: "dismissed",
    page: 1,
    pageSize: 20,
  });
  expect(cards()).toHaveLength(0);
  expect(container.textContent).toContain("Loading…");

  await act(async () => next.resolve(page([dismissed])));
  expect(container.textContent).toContain("Fine");
  expect(container.textContent).not.toContain("Loading…");
});

test("the old status's cards go as soon as another is asked for", async () => {
  api.listSkillReports.mockResolvedValue(page([report()]));
  await render();
  router.replace.mockImplementation(() => {});

  await click("Dismissed");

  expect(button("Dismissed").getAttribute("aria-pressed")).toBe("true");
  expect(cards()).toHaveLength(0);
  expect(container.textContent).toContain("Loading…");
});

test("resolving reloads the current page; other cards keep their text", async () => {
  const other = report({ id: "rep_2", details: "Another one" });
  const next = deferred<unknown>();
  api.listSkillReports
    .mockResolvedValueOnce(page([report(), other], { total: 22, page: 2 }))
    .mockReturnValue(next.promise);
  api.resolveSkillReport.mockResolvedValue({ resolvedReportIds: ["rep_1"] });
  await render("page=2");
  const note = () => cards().at(-1)!.querySelector("textarea")!;
  await act(async () => typeInto(note(), "Half written"));

  await click("Dismiss");

  expect(views()).toEqual([
    { status: "open", page: 2, pageSize: 20 },
    { status: "open", page: 2, pageSize: 20 },
  ]);
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  // The resolved card cannot be resolved again while it is still shown.
  expect(button("Dismiss", cards()[0]!).disabled).toBe(true);
  expect(button("Dismiss", cards()[1]!).disabled).toBe(false);
  expect(note().value).toBe("Half written");

  await act(async () =>
    next.resolve(page([{ ...other }], { total: 21, page: 2 })),
  );
  expect(cards()).toHaveLength(1);
  expect(note().value).toBe("Half written");
  expect(container.textContent).toContain("Report resolved.");
});

test("resolving the only report of page 2 moves to page 1 and keeps the notice", async () => {
  api.listSkillReports
    .mockResolvedValueOnce(page([report()], { total: 21, page: 2 }))
    .mockResolvedValueOnce(page([], { total: 20, page: 2 }))
    .mockResolvedValue(
      page([report({ id: "rep_2", details: "First page" })], { total: 20 }),
    );
  api.resolveSkillReport.mockResolvedValue({ resolvedReportIds: ["rep_1"] });
  await render("page=2");

  await click("Dismiss");
  await flush(4);

  expect(address.search).toBe("");
  expect(views().at(-1)).toEqual({ status: "open", page: 1, pageSize: 20 });
  expect(container.textContent).toContain("First page");
  expect(container.textContent).toContain("Report resolved.");
});

test("paging keeps the status in the address", async () => {
  api.listSkillReports.mockResolvedValue(page([dismissed], { total: 60 }));
  await render("status=dismissed");

  await clickNode(pageButton("Next page"));
  await flush(3);

  expect(address.search).toBe("page=2&status=dismissed");
  expect(views().at(-1)).toEqual({
    status: "dismissed",
    page: 2,
    pageSize: 20,
  });
});

test("a load failure offers a retry", async () => {
  api.listSkillReports
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce(page([]));
  await render();
  expect(container.textContent).toContain("Reports could not be loaded.");
  await click("Retry");
  expect(container.textContent).toContain("No open reports.");
});

test("hiding a review is offered only for a review report", () => {
  expect(reportActions(report() as never)).not.toContain("hide_review");
  expect(
    reportActions(
      report({
        review: { id: "r", rating: 1, excerpt: "", status: "visible" },
      }) as never,
    ),
  ).toContain("hide_review");
});
