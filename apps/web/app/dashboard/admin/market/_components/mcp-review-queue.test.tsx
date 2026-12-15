// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMarketReviewQueue: vi.fn(),
  publishMarketSubmission: vi.fn(),
  rejectMarketSubmission: vi.fn(),
}));
vi.mock("../../../../../lib/market-admin", () => api);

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
    usePathname: () => "/dashboard/admin/market/mcp-review",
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

import { McpReviewQueue } from "./mcp-review-queue";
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

const submission = (name: string) => ({
  identifier: `io.github.acme/${name}`,
  name,
  summary: "",
  repoUrl: null,
  transport: "stdio",
  authType: null,
  submittedBy: null,
  flags: ["command:sudo"],
  createdAt: "2026-09-21T00:00:00.000Z",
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
  ({ container } = await mountWithIntl(<McpReviewQueue />));
  await flush(3);
}

const views = () => api.listMarketReviewQueue.mock.calls.map(([view]) => view);
const pageButton = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const alertText = () =>
  container.querySelector('[role="alert"]')?.textContent ?? "";

test("loads the page and size in the address", async () => {
  api.listMarketReviewQueue.mockResolvedValue(
    page([submission("files")], { total: 120, page: 2, pageSize: 50 }),
  );
  await render("page=2&size=50");

  expect(views()).toEqual([{ page: 2, pageSize: 50 }]);
  expect(container.textContent).toContain("io.github.acme/files");
  expect(container.textContent).toContain("51–51 of 120");
});

test("the list dims while the next page loads", async () => {
  const next = deferred<unknown>();
  api.listMarketReviewQueue
    .mockResolvedValueOnce(page([submission("files")], { total: 60 }))
    .mockReturnValue(next.promise);
  await render();

  await click(pageButton("Next page"));
  expect(address.search).toBe("page=2");
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

  await act(async () =>
    next.resolve(page([submission("git")], { total: 60, page: 2 })),
  );
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
});

test("approving keeps the entry busy until the same page is loaded again", async () => {
  const next = deferred<unknown>();
  api.listMarketReviewQueue
    .mockResolvedValueOnce(page([submission("files")], { total: 60, page: 2 }))
    .mockReturnValue(next.promise);
  api.publishMarketSubmission.mockResolvedValue({});
  await render("page=2");

  await click(button("Approve and publish"));
  await flush(3);
  expect(api.publishMarketSubmission).toHaveBeenCalledWith(
    "io.github.acme/files",
  );
  expect(views()).toEqual([
    { page: 2, pageSize: 20 },
    { page: 2, pageSize: 20 },
  ]);
  expect(button("Approve and publish").disabled).toBe(true);
  expect(button("Reject").disabled).toBe(true);

  await act(async () =>
    next.resolve(page([submission("git")], { total: 59, page: 2 })),
  );
  expect(container.textContent).toContain("io.github.acme/git");
  expect(button("Approve and publish").disabled).toBe(false);
});

test("a refused decision says which and leaves the entry usable", async () => {
  api.listMarketReviewQueue.mockResolvedValue(page([submission("files")]));
  api.rejectMarketSubmission.mockRejectedValue(new Error("no"));
  await render();

  await click(button("Reject"));
  await flush(3);

  expect(alertText()).toContain("Action failed: io.github.acme/files");
  expect(button("Reject").disabled).toBe(false);
  expect(views()).toHaveLength(1);
});

test("deciding the only entry of page 2 moves to page 1", async () => {
  api.publishMarketSubmission.mockResolvedValue({});
  api.listMarketReviewQueue
    .mockResolvedValueOnce(page([submission("files")], { total: 21, page: 2 }))
    .mockResolvedValueOnce(page([], { total: 20, page: 2 }))
    .mockResolvedValue(page([submission("git")], { total: 20 }));
  await render("page=2");

  await click(button("Approve and publish"));
  await flush(4);

  expect(address.search).toBe("");
  expect(views().at(-1)).toEqual({ page: 1, pageSize: 20 });
  expect(container.textContent).toContain("io.github.acme/git");
});

test("back before a past-end move commits leaves nothing busy", async () => {
  const stale = deferred<unknown>();
  api.listMarketReviewQueue
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValue(page([submission("files")], { total: 20 }));
  router.replace.mockImplementation(() => {});
  await render("page=3");
  await act(async () => stale.resolve(page([], { total: 20, page: 3 })));
  expect(router.replace).toHaveBeenCalledTimes(1);

  await act(async () => address.set("size=50"));
  await flush(3);

  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  expect(container.textContent).toContain("io.github.acme/files");
});

test.each([
  [403, "You do not have permission to review market submissions."],
  [500, "Failed to load the review queue. Please try again."],
])("a %i says so and offers a retry", async (status, message) => {
  api.listMarketReviewQueue
    .mockRejectedValueOnce({ status })
    .mockResolvedValue(page([]));
  await render();

  expect(alertText()).toContain(message);
  expect(container.textContent).not.toContain("No submissions need review.");

  await click(button("Retry"));
  await flush(3);
  expect(container.textContent).toContain("No submissions need review.");
});
