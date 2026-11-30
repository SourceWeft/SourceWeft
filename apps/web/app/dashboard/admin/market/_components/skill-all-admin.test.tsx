// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type {
  ListRecentSkillMarketEventsResponse,
  ListSkillMarketAdminSkillsResponse,
  SkillMarketAdminSkill,
  SkillMarketEvent,
} from "@sourceweft/contracts";

const audit = vi.hoisted(() => ({
  listSkillMarketAdminSkills: vi.fn(),
  listSkillMarketEvents: vi.fn(),
  reinferAllSkillCategories: vi.fn(),
}));
vi.mock("../../../../../lib/skill-market-audit", async (original) => ({
  ...(await original<typeof import("../../../../../lib/skill-market-audit")>()),
  ...audit,
}));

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
    usePathname: () => "/dashboard/admin/market/skills",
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

import { DEFAULT_SKILLS_VIEW } from "../../../../../lib/admin-skills-query";
import { ADMIN_SEARCH_DEBOUNCE_MS } from "../../_components/admin-search-input";
import { SkillAllAdmin } from "./skill-all-admin";
import {
  button,
  click,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
} from "@/test/react";

let container: HTMLDivElement;

beforeAll(() => {
  // Radix Select scrolls to the chosen item; jsdom has no layout.
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  address.search = "";
  router.replace.mockImplementation((url: string) =>
    address.set(url.split("?")[1] ?? ""),
  );
});

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const skill: SkillMarketAdminSkill = {
  id: "skill_1",
  slug: "gh-acme-skills-pdf",
  displayName: "PDF",
  repo: "acme/skills",
  visibility: "restricted",
  listingHold: true,
  listingHoldBy: "admin",
  featured: true,
  verified: false,
  claimed: true,
  flagCount: 2,
  openReportCount: 1,
  installCount: 7,
  ratingAvg: 4.5,
  ratingCount: 2,
  updatedAt: "2026-09-22T00:00:00.000Z",
};
const event: SkillMarketEvent = {
  id: "e1",
  skillId: "skill_1",
  skillSlug: "gh-acme-skills-pdf",
  skillDisplayName: "PDF",
  repo: null,
  actorKind: "admin",
  actorUserId: "admin_1",
  actorName: "Ada",
  action: "listing.withdrawn",
  detail: { visibility: { from: "public", to: "restricted" } },
  createdAt: "2026-09-22T00:00:00.000Z",
};

function response(
  items: SkillMarketAdminSkill[],
  over: Partial<ListSkillMarketAdminSkillsResponse> = {},
): ListSkillMarketAdminSkillsResponse {
  return { items, total: items.length, page: 1, pageSize: 20, ...over };
}

function events(
  items: SkillMarketEvent[],
  over: Partial<ListRecentSkillMarketEventsResponse> = {},
): ListRecentSkillMarketEventsResponse {
  return { items, total: items.length, page: 1, pageSize: 20, ...over };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function render(search = "") {
  address.search = search;
  ({ container } = await mountWithIntl(<SkillAllAdmin />));
  await flush(2);
}

const lastView = () => api().lastCall?.[0];
const api = () => audit.listSkillMarketAdminSkills.mock;
const searchBox = () =>
  container.querySelector<HTMLInputElement>(
    'input[aria-label="Search skills"]',
  )!;
const skillRows = () => [
  ...container.querySelectorAll('[data-testid="admin-skill-row"]'),
];
const header = (label: string) =>
  button(label, container.querySelector("thead")!);
const accessibleName = (node: Element) =>
  (node.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
const filterTrigger = (filter: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="combobox"]')].find(
    (node) => accessibleName(node).startsWith(`${filter} `),
  )!;

const press = (node: Element, key: string) =>
  act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

async function choose(filter: string, option: string) {
  await press(filterTrigger(filter), "Enter");
  const item = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === option,
  )!;
  await press(item, "Enter");
  await flush(2);
}

async function wait(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush(2);
}

test("rows show standing and marks and link to the dashboard skill page", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(
    response([skill], { total: 45 }),
  );
  await render();

  expect(lastView()).toEqual(DEFAULT_SKILLS_VIEW);
  const row = skillRows()[0]!.closest("tr")!;
  expect(row.querySelector("a")?.getAttribute("href")).toBe(
    "/dashboard/skills/gh-acme-skills-pdf",
  );
  for (const text of [
    "Withdrawn",
    "Featured",
    "Claimed",
    "2 flags",
    "1 open report",
    "4.5 (2)",
    "acme/skills",
  ])
    expect(row.textContent).toContain(text);
  expect(row.textContent).not.toContain("Verified");
  expect(container.textContent).toContain("1–1 of 45");
  expect(button("Reset")).toBeUndefined();
});

test("says so when no skill matches", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([]));
  await render();
  expect(container.textContent).toContain("No skills match these filters.");
});

test("the address drives the request", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(
    response([skill], { total: 21, page: 2 }),
  );
  await render("standing=held&reported=true&page=2");
  expect(lastView()).toEqual({
    ...DEFAULT_SKILLS_VIEW,
    standing: "held",
    reported: "true",
    page: 2,
  });
  expect(filterTrigger("Standing").textContent).toContain(
    "Withdrawn by an admin",
  );
  expect(filterTrigger("Has open reports").textContent).toContain("Yes");
});

test("choosing a filter returns to page 1; reset clears them all", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(
    response([skill], { total: 60 }),
  );
  await render("page=2");

  await choose("Standing", "Public");
  expect(address.search).toBe("standing=public");
  expect(lastView()).toMatchObject({ page: 1, standing: "public" });
  for (const [filter, option] of [
    ["Featured", "Yes"],
    ["Verified", "No"],
    ["Claimed", "Yes"],
    ["Has scan flags", "No"],
    ["Has open reports", "Yes"],
  ] as const)
    await choose(filter, option);
  expect(address.search).toBe(
    "standing=public&featured=true&verified=false&claimed=true&flagged=false&reported=true",
  );

  await choose("Featured", "All");
  expect(address.search).not.toContain("featured");

  await click(button("Reset"));
  expect(address.search).toBe("");
  expect(lastView()).toEqual(DEFAULT_SKILLS_VIEW);
});

test("search is sent after the debounce, trimmed", async () => {
  vi.useFakeTimers();
  audit.listSkillMarketAdminSkills.mockResolvedValue(
    response([skill], { total: 60 }),
  );
  await render("page=2");

  await act(async () => typeInto(searchBox(), " pdf "));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS - 1);
  expect(router.replace).not.toHaveBeenCalled();
  await wait(1);

  expect(router.replace).toHaveBeenLastCalledWith(
    "/dashboard/admin/market/skills?q=pdf",
    { scroll: false },
  );
  expect(lastView()).toMatchObject({ page: 1, query: "pdf" });
});

test("reset drops a search that was still waiting to be sent", async () => {
  vi.useFakeTimers();
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  await render("standing=held");

  await act(async () => typeInto(searchBox(), "pdf"));
  await click(button("Reset"));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);

  expect(searchBox().value).toBe("");
  expect(address.search).toBe("");
});

test("headers sort: name A to Z first, the others biggest first", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  await render();

  await click(header("Installs"));
  expect(address.search).toBe("sort=installs");
  await click(header("Installs"));
  expect(address.search).toBe("sort=installs&order=asc");
  await click(header("Skill"));
  expect(address.search).toBe("sort=name&order=asc");
  expect(header("Skill").closest("th")?.getAttribute("aria-sort")).toBe(
    "ascending",
  );
  await click(header("Rating"));
  expect(address.search).toBe("sort=rating");
  await click(header("Updated"));
  expect(address.search).toBe("");
});

test("a page past the end moves to the last page", async () => {
  audit.listSkillMarketAdminSkills
    .mockResolvedValueOnce(response([], { total: 25, page: 9 }))
    .mockResolvedValue(response([skill], { total: 25, page: 2 }));
  await render("page=9");
  await flush(2);

  expect(address.search).toBe("page=2");
  expect(lastView()).toMatchObject({ page: 2 });
  expect(skillRows()).toHaveLength(1);
});

test("a slow earlier answer never replaces a newer one", async () => {
  const first = deferred<ListSkillMarketAdminSkillsResponse>();
  audit.listSkillMarketAdminSkills
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(
      response([{ ...skill, id: "skill_2", displayName: "Sheets" }]),
    );
  await render();
  await act(async () => address.set("q=sheets"));
  await flush(2);
  await act(async () => {
    first.resolve(response([skill]));
  });
  await flush(2);

  expect(skillRows()).toHaveLength(1);
  expect(skillRows()[0]!.textContent).toContain("Sheets");
});

test("a failed load shows Retry, and retries", async () => {
  audit.listSkillMarketAdminSkills
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(response([skill]));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );

  await click(button("Try again"));
  await flush(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(skillRows()).toHaveLength(1);
});

test("bulk re-inference asks first, then shows the counts", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  await render();
  const reinfer = () => button("Re-infer categories (auto only)");

  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
  await click(reinfer());
  expect(audit.reinferAllSkillCategories).not.toHaveBeenCalled();

  confirm.mockReturnValueOnce(true);
  audit.reinferAllSkillCategories.mockResolvedValue({
    considered: 12,
    changed: 3,
  });
  await click(reinfer());
  expect(audit.reinferAllSkillCategories).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Re-inferred 12 skills; 3 changed.");
});

/** The events block, so its pagination is not mistaken for the table's. */
const feedSection = () => button("Recent market events").closest("section")!;
const feedButton = (label: string) =>
  feedSection().querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  )!;

async function openFeed() {
  await click(button("Recent market events"));
  await flush(2);
}

test("the events feed loads when opened and pages by number", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  audit.listSkillMarketEvents
    .mockResolvedValueOnce(events([event], { total: 21 }))
    .mockResolvedValueOnce(
      events(
        [
          {
            ...event,
            id: "e2",
            action: "listing.auto_listed",
            actorKind: "system",
            actorUserId: "system:auto-list",
            actorName: null,
            detail: {},
          },
        ],
        { total: 21, page: 2 },
      ),
    );
  await render();
  expect(audit.listSkillMarketEvents).not.toHaveBeenCalled();

  await openFeed();
  expect(audit.listSkillMarketEvents).toHaveBeenCalledWith({
    page: 1,
    pageSize: 20,
  });
  const feed = () =>
    container.querySelector('[data-testid="market-events"]')!.textContent;
  expect(feed()).toContain("Withdrawn from the market");
  expect(feed()).toContain("Ada (admin)");
  expect(feed()).toContain("visibility: public → restricted");

  await click(feedButton("Next page"));
  await flush(2);
  expect(audit.listSkillMarketEvents).toHaveBeenLastCalledWith({
    page: 2,
    pageSize: 20,
  });
  expect(feed()).toContain("Listed automatically");
  expect(feed()).toContain("SourceWeft");
  expect(feed()).not.toContain("Withdrawn from the market");
  // The feed's page is not part of the address.
  expect(router.replace).not.toHaveBeenCalled();
});

test("choosing the page size already shown keeps the feed's page", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  audit.listSkillMarketEvents
    .mockResolvedValueOnce(events([event], { total: 41 }))
    .mockResolvedValue(events([event], { total: 41, page: 2 }));
  await render();
  await openFeed();
  await click(feedButton("Next page"));
  await flush(2);

  const trigger = [...feedSection().querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Rows per page"),
  )!;
  await press(trigger, "Enter");
  const current = [...document.querySelectorAll('[role="menuitemradio"]')].find(
    (node) => node.textContent?.trim() === "20",
  )!;
  await press(current, "Enter");
  await flush(2);

  expect(audit.listSkillMarketEvents).toHaveBeenCalledTimes(2);
  expect(audit.listSkillMarketEvents).toHaveBeenLastCalledWith({
    page: 2,
    pageSize: 20,
  });
}, 60_000); // Radix menus are slow in jsdom.

test("an empty events feed says so", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  audit.listSkillMarketEvents.mockResolvedValue(events([]));
  await render();
  await openFeed();
  expect(feedSection().textContent).toContain("Nothing recorded yet.");
});

test("a failed events load shows Retry, and retries", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  audit.listSkillMarketEvents
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(events([event]));
  await render();
  await openFeed();
  expect(feedSection().querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );

  await click(button("Try again", feedSection()));
  await flush(2);
  expect(feedSection().querySelector('[role="alert"]')).toBeNull();
  expect(feedSection().textContent).toContain("Withdrawn from the market");
});

test("an events page past the end moves to the last page", async () => {
  audit.listSkillMarketAdminSkills.mockResolvedValue(response([skill]));
  audit.listSkillMarketEvents
    .mockResolvedValueOnce(events([event], { total: 45 }))
    // Fewer events by the time the last page is asked for.
    .mockResolvedValueOnce(events([], { total: 25, page: 3 }))
    .mockResolvedValueOnce(events([event], { total: 25, page: 2 }));
  await render();
  await openFeed();
  await click(feedButton("Last page"));
  await flush(4);

  expect(audit.listSkillMarketEvents.mock.calls.map(([page]) => page)).toEqual([
    { page: 1, pageSize: 20 },
    { page: 3, pageSize: 20 },
    { page: 2, pageSize: 20 },
  ]);
  expect(feedSection().textContent).toContain("Withdrawn from the market");
});
