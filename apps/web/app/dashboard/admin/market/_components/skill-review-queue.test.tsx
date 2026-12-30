// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const admin = vi.hoisted(() => ({
  listSkillListingQueue: vi.fn(),
  listSkillReviewQueue: vi.fn(),
  listSkillPublicly: vi.fn(),
  delistSkill: vi.fn(),
  acknowledgeSkillVersion: vi.fn(),
  publishSkillSubmission: vi.fn(),
  rejectSkillSubmission: vi.fn(),
  getSkillReviewVersion: vi.fn(),
}));
vi.mock("../../../../../lib/skill-market-admin", () => admin);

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
    usePathname: () => "/dashboard/admin/market/skill-review",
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

import { SkillReviewQueues } from "./skill-review-queues";
import { parseCollectionSlugs } from "./skill-collections-admin";
import { button, click, flush, mountWithIntl, unmountAll } from "@/test/react";

let container: HTMLDivElement;
beforeEach(() => {
  address.search = "";
  commitAtOnce();
});
afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
});

const entry = {
  skillId: "skill_1",
  skillVersionId: "ver_1",
  slug: "gh-acme-skills-pdf",
  displayName: "PDF",
  description: "PDFs",
  submittedBy: "user_1",
  capability: "executable" as const,
  license: "MIT",
  sourceUrl: null,
  flags: ["egress:fetch"],
  createdAt: "2026-09-21T00:00:00.000Z",
};

/** `replace` commits at once; `commitLater` leaves it to the test. */
function commitAtOnce() {
  router.replace.mockImplementation((url: string) =>
    address.set(url.split("?")[1] ?? ""),
  );
}
const commitLater = () => router.replace.mockImplementation(() => {});
const askedFor = () =>
  (router.replace.mock.calls.at(-1)?.[0] as string).split("?")[1] ?? "";

function page(
  items: unknown[],
  over: { total?: number; page?: number; pageSize?: number } = {},
) {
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
  ({ container } = await mountWithIntl(<SkillReviewQueues />));
  await flush(3);
}

async function renderListing(items: unknown[]) {
  admin.listSkillReviewQueue.mockResolvedValue(page([]));
  admin.listSkillListingQueue.mockResolvedValueOnce(page(items));
  admin.listSkillListingQueue.mockResolvedValue(page(items.slice(1)));
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: "# PDF" });
  await render();
}

/** The review queue answers `items`, then `after` once reloaded. */
async function renderReview(items: unknown[], ...after: unknown[][]) {
  for (const answer of [items, ...after]) {
    admin.listSkillReviewQueue.mockResolvedValueOnce(page(answer));
  }
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();
}

const rows = () => [
  ...container.querySelectorAll<HTMLButtonElement>(
    '[data-testid="review-row"]',
  ),
];
const detail = () => container.querySelector('[data-testid="review-detail"]');
const queue = (name: "review" | "listing") =>
  container.querySelector<HTMLElement>(`[data-testid="${name}-queue"]`)!;
const pageButton = (name: "review" | "listing", label: string) =>
  queue(name).querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  )!;
const reviewViews = () =>
  admin.listSkillReviewQueue.mock.calls.map(([view]) => view);
const listingViews = () =>
  admin.listSkillListingQueue.mock.calls.map(([view]) => view);
const second = {
  ...entry,
  skillId: "skill_2",
  skillVersionId: "ver_2",
  slug: "gh-acme-skills-xlsx",
  displayName: "XLSX",
};

test("the first skill in the queue is open with its SKILL.md; choosing another opens that one", async () => {
  admin.getSkillReviewVersion.mockImplementation(
    async (_skillId: string, versionId: string) => ({
      skillContent: `# source of ${versionId}`,
    }),
  );
  await renderReview([
    entry,
    { ...second, flags: ["egress:fetch", "scripts:shell"] },
  ]);

  expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual([
    "true",
    "false",
  ]);
  expect(rows()[1]?.textContent).toContain("2 flags");
  expect(detail()?.textContent).toContain("gh-acme-skills-pdf");
  expect(detail()?.textContent).toContain("# source of ver_1");
  expect(admin.getSkillReviewVersion).toHaveBeenCalledWith("skill_1", "ver_1");

  await act(async () => rows()[1]!.click());
  await flush(2);
  expect(detail()?.textContent).toContain("gh-acme-skills-xlsx");
  expect(detail()?.textContent).toContain("# source of ver_2");
  expect(detail()?.textContent).not.toContain("gh-acme-skills-pdf");
});

test("deciding the open skill removes it and opens the next; the last one leaves an empty queue", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.publishSkillSubmission.mockResolvedValue({});
  admin.rejectSkillSubmission.mockResolvedValue({});
  await renderReview([entry, second], [second], []);

  await act(async () => button("Approve and publish")!.click());
  expect(admin.publishSkillSubmission).toHaveBeenCalledWith("ver_1", undefined);
  expect(rows()).toHaveLength(1);
  expect(detail()?.textContent).toContain("gh-acme-skills-xlsx");

  await act(async () => button("Reject")!.click());
  expect(admin.rejectSkillSubmission).toHaveBeenCalledWith("ver_2", undefined);
  expect(detail()).toBeNull();
  expect(container.textContent).toContain("No skill submissions need review.");
});

test("a SKILL.md that fails to load says so and leaves the decision available", async () => {
  admin.getSkillReviewVersion.mockRejectedValue(new Error("offline"));
  await renderReview([entry]);
  expect(detail()?.textContent).toContain("Failed to load SKILL.md.");
  expect(button("Approve and publish")).toBeDefined();
});

test("a public skill's new version shows why it is here and what changed; keeping it acknowledges the version", async () => {
  admin.acknowledgeSkillVersion.mockResolvedValue({});
  await renderListing([
    {
      ...entry,
      reason: "new-version-scripts",
      visibility: "public",
      changes: {
        added: ["scripts/run.sh"],
        removed: [],
        modified: ["SKILL.md"],
        newScripts: ["scripts/run.sh"],
        newFlags: [],
        compareUrl: "https://github.com/acme/skills/compare/a...b",
      },
    },
  ]);
  expect(container.textContent).toContain("Public · new version adds scripts");
  const changes = container.querySelector(
    '[data-testid="listing-queue-changes"]',
  );
  expect(changes?.textContent).toContain("New scripts: scripts/run.sh");
  expect(changes?.textContent).toContain("Modified: SKILL.md");
  expect(changes?.querySelector("a")?.href).toBe(
    "https://github.com/acme/skills/compare/a...b",
  );
  expect(button("List publicly")).toBeUndefined();

  await act(async () => button("Keep public")!.click());
  expect(admin.acknowledgeSkillVersion).toHaveBeenCalledWith("ver_1");
  expect(admin.listSkillPublicly).not.toHaveBeenCalled();
  // Decided: it leaves the list.
  expect(container.textContent).not.toContain("gh-acme-skills-pdf");
});

test("withdrawing a public skill's new version delists it", async () => {
  admin.delistSkill.mockResolvedValue({});
  await renderListing([
    {
      ...entry,
      reason: "new-version-flags",
      visibility: "public",
      changes: null,
    },
  ]);
  await act(async () => button("Withdraw")!.click());
  expect(admin.delistSkill).toHaveBeenCalledWith("skill_1");
  expect(admin.acknowledgeSkillVersion).not.toHaveBeenCalled();
});

test("a flagged skill that is not public yet is still listed or kept private", async () => {
  admin.listSkillPublicly.mockResolvedValue({});
  // As an older API sends it: no reason at all.
  await renderListing([entry]);
  expect(button("Keep public")).toBeUndefined();
  await act(async () => button("List publicly")!.click());
  expect(admin.listSkillPublicly).toHaveBeenCalledWith("skill_1");
});

test("collection slugs are read one per line or comma-separated, in order, once each", () => {
  expect(parseCollectionSlugs(" pdf \n\nxlsx, docx\npdf\n")).toEqual([
    "pdf",
    "xlsx",
    "docx",
  ]);
  expect(parseCollectionSlugs("  \n ")).toEqual([]);
});

test("each queue loads its own page from the address and the badge shows the total", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.listSkillReviewQueue.mockResolvedValue(
    page([entry], { total: 38126, page: 2, pageSize: 50 }),
  );
  admin.listSkillListingQueue.mockResolvedValue(
    page([second], { total: 250, page: 3, pageSize: 100 }),
  );
  await render("page=2&size=50&listingPage=3&listingSize=100");

  expect(reviewViews()).toEqual([{ page: 2, pageSize: 50 }]);
  expect(listingViews()).toEqual([{ page: 3, pageSize: 100 }]);
  expect(container.querySelector("h1")?.textContent).toContain("38126");
  expect(container.querySelector("h2")?.textContent).toContain("250");
  expect(queue("review").textContent).toContain("51–51 of 38126");
  expect(queue("listing").textContent).toContain("201–201 of 250");
  expect(button("Load more")).toBeUndefined();
});

test("paging one queue leaves the other's page alone and does not reload it", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.listSkillReviewQueue.mockResolvedValue(page([entry], { total: 60 }));
  admin.listSkillListingQueue.mockResolvedValue(page([second], { total: 60 }));
  await render();

  await click(pageButton("listing", "Next page"));
  await flush(2);
  expect(address.search).toBe("listingPage=2");
  expect(reviewViews()).toHaveLength(1);

  await click(pageButton("review", "Next page"));
  await flush(2);
  expect(address.search).toBe("page=2&listingPage=2");
  expect(reviewViews().at(-1)).toEqual({ page: 2, pageSize: 20 });
  expect(listingViews()).toEqual([
    { page: 1, pageSize: 20 },
    { page: 2, pageSize: 20 },
  ]);
});

test("the list dims while the next page loads", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  const next = deferred<unknown>();
  admin.listSkillReviewQueue
    .mockResolvedValueOnce(page([entry], { total: 60 }))
    .mockReturnValue(next.promise);
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();

  await click(pageButton("review", "Next page"));
  const busy = () => queue("review").querySelector('[aria-busy="true"]');
  expect(busy()).not.toBeNull();
  expect(pageButton("review", "Next page").disabled).toBe(true);

  await act(async () => next.resolve(page([second], { total: 60 })));
  expect(busy()).toBeNull();
});

test("a decided skill stays busy until the page is loaded again, and the page is the same", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.publishSkillSubmission.mockResolvedValue({});
  const next = deferred<unknown>();
  admin.listSkillReviewQueue
    .mockResolvedValueOnce(page([entry], { total: 60, page: 2 }))
    .mockReturnValue(next.promise);
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render("page=2");

  await click(button("Approve and publish"));
  await flush(3);
  expect(reviewViews()).toEqual([
    { page: 2, pageSize: 20 },
    { page: 2, pageSize: 20 },
  ]);
  expect(button("Approve and publish").disabled).toBe(true);
  expect(button("Reject").disabled).toBe(true);

  await act(async () => next.resolve(page([second], { total: 59, page: 2 })));
  expect(detail()?.textContent).toContain("XLSX");
  expect(button("Approve and publish").disabled).toBe(false);
});

test("deciding the only skill of page 2 moves to page 1", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.publishSkillSubmission.mockResolvedValue({});
  admin.listSkillReviewQueue
    .mockResolvedValueOnce(page([entry], { total: 21, page: 2 }))
    .mockResolvedValueOnce(page([], { total: 20, page: 2 }))
    .mockResolvedValue(page([second], { total: 20 }));
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render("page=2");

  await click(button("Approve and publish"));
  await flush(4);

  expect(address.search).toBe("");
  expect(reviewViews().at(-1)).toEqual({ page: 1, pageSize: 20 });
  expect(detail()?.textContent).toContain("XLSX");
});

test("a decision that finishes after the page changed loads the page shown then", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  const running = deferred<unknown>();
  admin.publishSkillSubmission.mockReturnValue(running.promise);
  admin.listSkillReviewQueue.mockResolvedValue(page([entry], { total: 60 }));
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();
  await click(button("Approve and publish"));
  await act(async () => address.set("page=3"));
  await flush(2);
  admin.listSkillReviewQueue.mockClear();

  await act(async () => running.resolve({}));
  await flush(3);

  expect(reviewViews()).toEqual([{ page: 3, pageSize: 20 }]);
});

test("a refused decision says which, keeps the page and leaves the skill usable", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.publishSkillSubmission.mockRejectedValue(new Error("no"));
  await renderReview([entry]);

  await click(button("Approve and publish"));
  await flush(3);

  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Action failed: gh-acme-skills-pdf",
  );
  expect(button("Approve and publish").disabled).toBe(false);
  expect(reviewViews()).toHaveLength(1);
});

test.each([
  [403, "You do not have permission to review skill submissions."],
  [500, "Failed to load the skill review queue. Please try again."],
])("a %i from the queue says so", async (status, message) => {
  admin.listSkillReviewQueue.mockRejectedValue({ status });
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();

  expect(queue("review").textContent).toContain(message);
  expect(queue("review").textContent).not.toContain(
    "No skill submissions need review.",
  );
});

test("Retry loads a failed queue again", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.listSkillReviewQueue
    .mockRejectedValueOnce({ status: 500 })
    .mockResolvedValue(page([entry]));
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();

  await click(button("Retry"));
  await flush(3);

  expect(reviewViews()).toHaveLength(2);
  expect(detail()?.textContent).toContain("gh-acme-skills-pdf");
  expect(button("Retry")).toBeUndefined();
});

test.each([
  ["the page", "page=2"],
  ["the page size", "size=50"],
])("changing %s drops the failed decision's message", async (_what, search) => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.publishSkillSubmission.mockRejectedValue(new Error("no"));
  admin.listSkillReviewQueue.mockResolvedValue(page([entry], { total: 60 }));
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render();
  await click(button("Approve and publish"));
  await flush(3);
  expect(container.textContent).toContain("Action failed");

  await act(async () => address.set(search));
  await flush(3);

  expect(container.textContent).not.toContain("Action failed");
});

test("a failed decision's message stays when its page is loaded again", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  const running = deferred<unknown>();
  admin.publishSkillSubmission
    .mockReturnValueOnce(running.promise)
    .mockRejectedValue(new Error("no"));
  await renderReview([entry, second], [second]);
  // The first decision is still running when the second one fails.
  await click(button("Approve and publish"));
  await act(async () => rows()[1]!.click());
  await click(button("Approve and publish"));
  await flush(3);

  await act(async () => running.resolve({}));
  await flush(3);

  expect(reviewViews()).toHaveLength(2);
  expect(container.textContent).toContain("Action failed: gh-acme-skills-xlsx");
});

test("both queues past the end settle on both last pages", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  admin.listSkillReviewQueue.mockImplementation(async ({ page: asked }) =>
    page(asked > 1 ? [] : [entry], { total: 20, page: asked }),
  );
  admin.listSkillListingQueue.mockImplementation(async ({ page: asked }) =>
    page(asked > 2 ? [] : [second], { total: 40, page: asked }),
  );
  // Neither navigation has committed when the other queue answers.
  commitLater();
  await render("page=3&listingPage=4");

  expect(askedFor()).toBe("listingPage=2");
  await act(async () => address.set(askedFor()));
  await flush(3);

  expect(reviewViews().at(-1)).toEqual({ page: 1, pageSize: 20 });
  expect(listingViews().at(-1)).toEqual({ page: 2, pageSize: 20 });
  expect(queue("review").textContent).toContain("gh-acme-skills-pdf");
  expect(queue("listing").textContent).toContain("gh-acme-skills-xlsx");
});

test("a past-end answer moves its queue while the other queue's change is on its way", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  const listing = deferred<unknown>();
  admin.listSkillReviewQueue.mockResolvedValue(page([entry], { total: 60 }));
  admin.listSkillListingQueue.mockReturnValueOnce(listing.promise);
  admin.listSkillListingQueue.mockResolvedValue(page([second], { total: 40 }));
  await render("listingPage=3");
  commitLater();
  await click(pageButton("review", "Next page"));

  await act(async () => listing.resolve(page([], { total: 40, page: 3 })));
  await flush(2);

  expect(askedFor()).toBe("page=2&listingPage=2");
});

test("a past-end answer is ignored while its own queue's change is on its way", async () => {
  admin.getSkillReviewVersion.mockResolvedValue({ skillContent: null });
  const stale = deferred<unknown>();
  admin.publishSkillSubmission.mockResolvedValue({});
  admin.listSkillReviewQueue
    .mockResolvedValueOnce(page([entry], { total: 60, page: 3 }))
    .mockReturnValue(stale.promise);
  admin.listSkillListingQueue.mockResolvedValue(page([]));
  await render("page=3");
  commitLater();
  await click(pageButton("review", "First page"));
  // A reload of page 3, which is still the one shown, now finds it gone.
  await click(button("Approve and publish"));
  await flush(2);
  await act(async () => stale.resolve(page([], { total: 40, page: 3 })));
  await flush(2);

  expect(router.replace).toHaveBeenCalledTimes(1);
  expect(askedFor()).toBe("");
});
