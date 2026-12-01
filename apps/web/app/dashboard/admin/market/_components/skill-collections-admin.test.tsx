// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  ListSkillCollectionsAdminResponse,
  SkillCollectionAdmin,
} from "@sourceweft/contracts";

const api = vi.hoisted(() => ({
  listSkillCollections: vi.fn(),
  createSkillCollection: vi.fn(),
  updateSkillCollection: vi.fn(),
  setSkillCollectionItems: vi.fn(),
  deleteSkillCollection: vi.fn(),
}));
vi.mock("../../../../../lib/skill-market-admin", async (original) => ({
  ...(await original<typeof import("../../../../../lib/skill-market-admin")>()),
  ...api,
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
    usePathname: () => "/dashboard/admin/market/collections",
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

import { SkillCollectionsAdmin } from "./skill-collections-admin";
import {
  button,
  click,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
} from "@/test/react";

let container: HTMLDivElement;
let unmount: () => Promise<void>;

beforeEach(() => {
  address.search = "";
  router.replace.mockImplementation((url: string) =>
    address.set(url.split("?")[1] ?? ""),
  );
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
});

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function collection(
  slug: string,
  over: Partial<SkillCollectionAdmin> = {},
): SkillCollectionAdmin {
  return {
    id: `id-${slug}`,
    slug,
    title: `Title ${slug}`,
    summary: "",
    position: 0,
    published: false,
    items: [],
    createdAt: "2026-09-21T00:00:00.000Z",
    updatedAt: "2026-09-21T00:00:00.000Z",
    ...over,
  };
}

function response(
  items: SkillCollectionAdmin[],
  over: Partial<ListSkillCollectionsAdminResponse> = {},
): ListSkillCollectionsAdminResponse {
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
  ({ container, unmount } = await mountWithIntl(<SkillCollectionsAdmin />));
  await flush(2);
}

const views = () => api.listSkillCollections.mock.calls.map(([view]) => view);
const card = (slug: string) =>
  container.querySelector<HTMLElement>(`[data-testid="collection-${slug}"]`);
const publishSwitch = (slug: string) =>
  card(slug)!.querySelector<HTMLButtonElement>('[role="switch"]')!;
const input = (label: string, scope: ParentNode = container) =>
  scope.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const nextPage = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!;

async function submitNew(slug = "office", title = "Office") {
  await act(async () => typeInto(input("Slug"), slug));
  await act(async () =>
    typeInto(input("Title", container.querySelector("form")!), title),
  );
  await click(button("Create"));
  await flush(3);
}

async function remove(slug: string) {
  await click(button("Delete", card(slug)!));
  await flush(3);
}

async function goTo(search: string) {
  await act(async () => address.set(search));
  await flush(2);
}

test("loads the page in the address", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a"), collection("b")], {
      total: 60,
      page: 2,
      pageSize: 50,
    }),
  );
  await render("page=2&size=50");

  expect(views()).toEqual([{ page: 2, pageSize: 50 }]);
  expect(card("a")).not.toBeNull();
  expect(card("b")).not.toBeNull();
  expect(container.textContent).toContain("51–52 of 60");
});

test("a bad address shows the first page; the footer moves between pages", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a")], { total: 60 }),
  );
  await render("page=0&size=7");
  expect(views()).toEqual([{ page: 1, pageSize: 20 }]);

  await click(nextPage());
  await flush(2);

  expect(address.search).toBe("page=2");
  expect(views().at(-1)).toEqual({ page: 2, pageSize: 20 });
});

test("no collections says so, without a footer", async () => {
  api.listSkillCollections.mockResolvedValue(response([]));
  await render();
  expect(container.textContent).toContain("No collections yet.");
  expect(nextPage()).toBeNull();
});

test("creating loads the current page again and says where it may be", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a")], { total: 21, page: 2 }),
  );
  api.createSkillCollection.mockResolvedValue(
    collection("office", { title: "Office" }),
  );
  await render("page=2");

  await submitNew();

  expect(api.createSkillCollection).toHaveBeenCalledWith({
    slug: "office",
    title: "Office",
  });
  expect(views()).toEqual([
    { page: 2, pageSize: 20 },
    { page: 2, pageSize: 20 },
  ]);
  // The list is the server's: nothing is added to the page by hand.
  expect(card("office")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Created “Office”. The list is ordered by position, so it may be on another page.",
  );
  expect(input("Slug").value).toBe("");
});

test("a refused create keeps what was typed and does not reload", async () => {
  api.listSkillCollections.mockResolvedValue(response([collection("a")]));
  api.createSkillCollection.mockRejectedValue(new Error("Slug taken"));
  await render();

  await submitNew();

  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Slug taken",
  );
  expect(input("Slug").value).toBe("office");
  expect(card("a")).not.toBeNull();
  expect(views()).toHaveLength(1);
});

test("a create that finishes after the page changed loads the page shown then", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a")], { total: 60 }),
  );
  const running = deferred<SkillCollectionAdmin>();
  api.createSkillCollection.mockReturnValue(running.promise);
  await render();
  await submitNew();
  await goTo("page=3");
  api.listSkillCollections.mockClear();

  await act(async () => running.resolve(collection("office")));
  await flush(3);

  expect(views()).toEqual([{ page: 3, pageSize: 20 }]);
});

test("deleting loads the current page again", async () => {
  api.listSkillCollections
    .mockResolvedValueOnce(response([collection("a"), collection("b")]))
    .mockResolvedValue(response([collection("b")]));
  api.deleteSkillCollection.mockResolvedValue({ deleted: true });
  await render();

  await remove("a");

  expect(api.deleteSkillCollection).toHaveBeenCalledWith("id-a");
  expect(views()).toHaveLength(2);
  expect(card("a")).toBeNull();
  expect(card("b")).not.toBeNull();
});

test("a refused delete says why and leaves the card usable", async () => {
  api.listSkillCollections.mockResolvedValue(response([collection("a")]));
  api.deleteSkillCollection.mockRejectedValue(new Error("Nope"));
  await render();

  await remove("a");

  expect(card("a")!.textContent).toContain("Nope");
  expect(button("Delete", card("a")!).disabled).toBe(false);
  expect(views()).toHaveLength(1);
});

test("deleting the only collection of page 2 moves to page 1", async () => {
  api.listSkillCollections
    .mockResolvedValueOnce(
      response([collection("last")], { total: 21, page: 2 }),
    )
    .mockResolvedValueOnce(response([], { total: 20, page: 2 }))
    .mockResolvedValue(response([collection("first")], { total: 20 }));
  api.deleteSkillCollection.mockResolvedValue({ deleted: true });
  await render("page=2");

  await remove("last");
  await flush(2);

  expect(address.search).toBe("");
  expect(views().at(-1)).toEqual({ page: 1, pageSize: 20 });
  expect(card("first")).not.toBeNull();
  expect(card("last")).toBeNull();
});

test("a delete that finishes after the page changed loads the page shown then", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a")], { total: 60 }),
  );
  const running = deferred<{ deleted: boolean }>();
  api.deleteSkillCollection.mockReturnValue(running.promise);
  await render();
  await remove("a");
  await goTo("page=3");
  api.listSkillCollections.mockClear();

  await act(async () => running.resolve({ deleted: true }));
  await flush(3);

  expect(views()).toEqual([{ page: 3, pageSize: 20 }]);
});

test("the publish switch updates the card without loading again", async () => {
  api.listSkillCollections.mockResolvedValue(
    response([collection("a"), collection("b")]),
  );
  api.updateSkillCollection.mockResolvedValue(
    collection("a", { published: true }),
  );
  await render();

  await click(publishSwitch("a"));
  await flush(3);

  expect(api.updateSkillCollection).toHaveBeenCalledWith("id-a", {
    published: true,
  });
  expect(publishSwitch("a").getAttribute("aria-checked")).toBe("true");
  expect(publishSwitch("b").getAttribute("aria-checked")).toBe("false");
  expect(card("a")!.textContent).toContain("Saved");
  expect(views()).toHaveLength(1);
});

test("a save that finishes after the page changed adds no card there", async () => {
  api.listSkillCollections
    .mockResolvedValueOnce(response([collection("a")], { total: 21 }))
    .mockResolvedValue(response([collection("b")], { total: 21, page: 2 }));
  const running = deferred<SkillCollectionAdmin>();
  api.updateSkillCollection.mockReturnValue(running.promise);
  await render();
  await click(publishSwitch("a"));
  await goTo("page=2");

  await act(async () => running.resolve(collection("a", { published: true })));
  await flush(3);

  expect(card("a")).toBeNull();
  expect(card("b")).not.toBeNull();
  expect(views()).toHaveLength(2);
});

test("someone who is not an admin is told so", async () => {
  api.listSkillCollections.mockRejectedValue({ status: 403 });
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "You do not have permission to manage collections.",
  );
  expect(container.textContent).not.toContain("No collections yet.");
});

test("a failed page change shows the failure, not the previous page", async () => {
  api.listSkillCollections
    .mockResolvedValueOnce(response([collection("a")], { total: 21 }))
    .mockRejectedValue(new Error("offline"));
  await render();

  await goTo("page=2");

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Failed to load collections. Please try again.",
  );
  expect(card("a")).toBeNull();
});

test("a create that finishes after leaving the page loads nothing", async () => {
  api.listSkillCollections.mockResolvedValue(response([]));
  const running = deferred<SkillCollectionAdmin>();
  api.createSkillCollection.mockReturnValue(running.promise);
  await render();
  await submitNew();
  await unmount();
  api.listSkillCollections.mockClear();

  await act(async () => running.resolve(collection("office")));
  await flush(3);

  expect(views()).toEqual([]);
});
