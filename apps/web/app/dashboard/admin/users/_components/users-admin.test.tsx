// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type {
  AdminUserListItem,
  AdminUserListResponse,
} from "@sourceweft/contracts";

const api = vi.hoisted(() => ({ listAdminUsers: vi.fn() }));
vi.mock("../../../../../lib/admin-users", async (original) => ({
  ...(await original<typeof import("../../../../../lib/admin-users")>()),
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
    usePathname: () => "/dashboard/admin/users",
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

import { DEFAULT_USERS_VIEW } from "../../../../../lib/admin-users-query";
import { UsersAdmin } from "./users-admin";
import { ADMIN_SEARCH_DEBOUNCE_MS } from "../../_components/admin-search-input";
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
});

function user(over: Partial<AdminUserListItem> = {}): AdminUserListItem {
  return {
    id: "u1",
    email: "ada@example.com",
    name: "Ada Lovelace",
    username: "ada",
    emailVerified: true,
    createdAt: "2026-01-02T03:04:05.000Z",
    lastSeenAt: null,
    isAdmin: false,
    suspended: false,
    ...over,
  };
}

function response(
  items: AdminUserListItem[],
  over: Partial<AdminUserListResponse> = {},
): AdminUserListResponse {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
    billingAvailable: true,
    ...over,
  };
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
  ({ container } = await mountWithIntl(<UsersAdmin />));
  await flush(2);
}

const searchBox = () =>
  container.querySelector<HTMLInputElement>(
    'input[aria-label="Search users"]',
  )!;
const rows = () => [...container.querySelectorAll("tbody tr")];
const lastView = () => api.listAdminUsers.mock.lastCall?.[0];
const labelled = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
/** What a screen reader calls the node: the text `aria-labelledby` points to. */
const accessibleName = (node: Element) =>
  (node.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
const filterTrigger = (filter: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="combobox"]')].find(
    (node) => accessibleName(node).startsWith(`${filter} `),
  ) ?? null;
const header = (label: string) =>
  button(label, container.querySelector("thead")!);

async function type(text: string) {
  await act(async () => typeInto(searchBox(), text));
}

async function wait(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush(2);
}

const press = (node: Element, key: string) =>
  act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

async function choose(filter: string, option: string) {
  await press(filterTrigger(filter)!, "Enter");
  const item = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === option,
  )!;
  await press(item, "Enter");
  await flush(2);
}

test("lists users linking to each one, with the total", async () => {
  api.listAdminUsers.mockResolvedValue(
    response(
      [
        user({ suspended: true }),
        user({
          id: "u2",
          email: "bob@example.com",
          name: null,
          username: "bobby",
          lastSeenAt: "2026-03-04T12:00:00.000Z",
        }),
      ],
      { total: 45 },
    ),
  );
  await render();

  expect(lastView()).toEqual(DEFAULT_USERS_VIEW);
  expect(container.querySelector("tbody a")?.getAttribute("href")).toBe(
    "/dashboard/admin/users/u1",
  );
  const [first, second] = rows();
  expect(first!.textContent).toContain("Ada Lovelace");
  expect(first!.textContent).toContain("Suspended");
  expect(first!.textContent).toContain("—");
  expect(second!.textContent).toContain("bobby");
  expect(second!.textContent).toContain("Mar 4, 2026");
  expect(second!.textContent).not.toContain("Suspended");
  expect(container.textContent).toContain("1–2 of 45");
  expect(container.textContent).toContain("Page 1 of 3");
  expect(container.textContent).toContain("Rows per page: 20");
});

test("says so when nobody matches", async () => {
  api.listAdminUsers.mockResolvedValue(response([]));
  await render();
  expect(container.textContent).toContain("No users found");
  expect(labelled("Next page")).toBeNull();
});

test("reads filters and page from the address", async () => {
  api.listAdminUsers.mockResolvedValue(
    response([user()], { total: 21, page: 2 }),
  );
  await render("status=suspended&page=2&q=ada");
  expect(lastView()).toEqual({
    ...DEFAULT_USERS_VIEW,
    status: "suspended",
    page: 2,
    query: "ada",
  });
  expect(searchBox().value).toBe("ada");
  expect(searchBox().maxLength).toBe(200);
  expect(filterTrigger("Status")!.textContent).toContain("Suspended");
});

test("a filter is announced with its name and its selected value", async () => {
  api.listAdminUsers.mockResolvedValue(response([user()]));
  await render("status=suspended");
  const names = () =>
    [...container.querySelectorAll('[role="combobox"]')]
      .slice(0, 3)
      .map(accessibleName);
  expect(names()).toEqual([
    "Status Suspended",
    "Email verification All",
    "Plan All",
  ]);

  await choose("Plan", "Pro");
  expect(names()[2]).toBe("Plan Pro");
});

test("changing a filter or sort returns to page 1", async () => {
  api.listAdminUsers.mockResolvedValue(response([user()], { total: 60 }));
  await render("page=2");

  await choose("Status", "Suspended");
  expect(address.search).toBe("status=suspended");
  expect(lastView()).toMatchObject({ page: 1, status: "suspended" });

  await choose("Email verification", "Not verified");
  expect(address.search).toBe("status=suspended&verified=false");

  await choose("Plan", "Pro");
  expect(address.search).toBe(
    "status=suspended&verified=false&plan=individual_pro",
  );

  await click(button("Reset"));
  expect(address.search).toBe("");
  expect(button("Reset")).toBeUndefined();

  // A newly chosen column starts newest first for a date, A to Z for email.
  await act(async () => address.set("page=3"));
  await click(header("Last active"));
  expect(address.search).toBe("sort=lastSeenAt");
  await click(header("Last active"));
  expect(address.search).toBe("sort=lastSeenAt&order=asc");
  await click(header("User"));
  expect(address.search).toBe("sort=email&order=asc");
  expect(header("User").closest("th")?.getAttribute("aria-sort")).toBe(
    "ascending",
  );
  await click(header("Registered"));
  expect(address.search).toBe("");
});

test("typing in search waits, then writes q to the address", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()], { total: 60 }));
  await render("page=2");

  await type(" bob ");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS - 1);
  expect(router.replace).not.toHaveBeenCalled();
  await wait(1);

  expect(router.replace).toHaveBeenLastCalledWith(
    "/dashboard/admin/users?q=bob",
    { scroll: false },
  );
  expect(lastView()).toMatchObject({ page: 1, query: "bob" });
  expect(searchBox().value).toBe(" bob ");
});

test("an unchanged search keeps a shared page", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(
    response([user()], { total: 60, page: 3 }),
  );
  await render("q=ada&page=3");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  await type("ada ");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(router.replace).not.toHaveBeenCalled();
  expect(address.search).toBe("q=ada&page=3");
});

test("the search box follows the address, and reset drops what was typed", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()]));
  await render("q=ada");

  // Back or a shared link.
  await act(async () => address.set("q=bob"));
  expect(searchBox().value).toBe("bob");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(router.replace).not.toHaveBeenCalled();

  await type("bobby");
  await click(button("Reset"));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(searchBox().value).toBe("");
  expect(address.search).toBe("");
});

test("reset after a search was sent empties the box and the request", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()]));
  await render();

  await type("bob");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(lastView()).toMatchObject({ query: "bob" });
  await click(button("Reset"));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);

  expect(searchBox().value).toBe("");
  expect(lastView()).toEqual(DEFAULT_USERS_VIEW);
});

test("reset drops a search that was still waiting to be sent", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()]));
  await render("status=suspended");

  await type("bob");
  await click(button("Reset"));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);

  expect(searchBox().value).toBe("");
  expect(address.search).toBe("");
  expect(lastView()).toEqual(DEFAULT_USERS_VIEW);
});

test("keeps what is typed while the address catches up", async () => {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()]));
  // The router applies the address a moment after being asked.
  let pending = "";
  router.replace.mockImplementation((url: string) => {
    pending = url.split("?")[1] ?? "";
  });
  await render();

  await type("al");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  await type("alice");
  await act(async () => address.set(pending));
  expect(searchBox().value).toBe("alice");
});

test("the next-page button writes page 2", async () => {
  api.listAdminUsers.mockResolvedValue(response([user()], { total: 45 }));
  await render();
  await click(labelled("Next page")!);
  await flush(2);
  expect(router.replace).toHaveBeenLastCalledWith(
    "/dashboard/admin/users?page=2",
    { scroll: false },
  );
  expect(lastView()).toMatchObject({ page: 2 });
});

test("a page past the end moves to the last page", async () => {
  const last = deferred<AdminUserListResponse>();
  api.listAdminUsers
    .mockResolvedValueOnce(response([], { total: 25, page: 9 }))
    .mockReturnValueOnce(last.promise);
  await render("page=9");

  expect(address.search).toBe("page=2");
  expect(lastView()).toMatchObject({ page: 2 });
  expect(container.textContent).not.toContain("No users found");

  await act(async () => {
    last.resolve(response([user()], { total: 25, page: 2 }));
  });
  await flush(2);
  expect(container.textContent).toContain("ada@example.com");
});

test("hides the plan filter without billing", async () => {
  api.listAdminUsers.mockResolvedValue(response([user()]));
  await render();
  expect(filterTrigger("Plan")).not.toBeNull();

  await unmountAll();
  api.listAdminUsers.mockResolvedValue(
    response([user()], { billingAvailable: false }),
  );
  await render();
  expect(filterTrigger("Status")).not.toBeNull();
  expect(filterTrigger("Plan")).toBeNull();
});

test("a slow earlier response never replaces a newer one", async () => {
  const first = deferred<AdminUserListResponse>();
  const second = deferred<AdminUserListResponse>();
  api.listAdminUsers
    .mockResolvedValueOnce(response([user()]))
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  await render();

  await act(async () => address.set("q=alice"));
  // The old rows stay, marked busy, while the new ones load.
  expect(container.textContent).toContain("ada@example.com");
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  await act(async () => address.set("q=bob"));

  await act(async () => {
    second.resolve(response([user({ id: "u2", email: "bob@example.com" })]));
  });
  await flush(2);
  await act(async () => {
    first.resolve(response([user({ id: "u3", email: "alice@example.com" })]));
  });
  await flush(2);

  expect(container.textContent).toContain("bob@example.com");
  expect(container.textContent).not.toContain("alice@example.com");
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
});

test("shows the error with a retry", async () => {
  api.listAdminUsers
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(response([user()]));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );

  await click(button("Try again"));
  await flush(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("ada@example.com");
});

/**
 * The real router applies an address some time after `replace`. This one only
 * records what was asked for, until the test commits it.
 */
function deferRouter() {
  const asked: string[] = [];
  router.replace.mockImplementation((url: string) => {
    asked.push(url);
  });
  return {
    asked,
    commit: (url = asked.at(-1)!) =>
      act(async () => address.set(url.split("?")[1] ?? "")),
  };
}

const BASE = "/dashboard/admin/users";

async function renderDeferred(search = "") {
  vi.useFakeTimers();
  api.listAdminUsers.mockResolvedValue(response([user()], { total: 60 }));
  const navigation = deferRouter();
  await render(search);
  return navigation;
}

test("reset is not undone by the search box before the address catches up", async () => {
  const { asked, commit } = await renderDeferred("q=ada&status=suspended");

  await click(button("Reset"));
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(asked).toEqual([BASE]);

  await commit();
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(asked).toEqual([BASE]);
  expect(searchBox().value).toBe("");
});

test("a filter chosen while a search is waiting keeps both", async () => {
  const { asked, commit } = await renderDeferred();

  await type("bob");
  await choose("Status", "Suspended");
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(asked.at(-1)).toBe(`${BASE}?q=bob&status=suspended`);

  await commit();
  await wait(ADMIN_SEARCH_DEBOUNCE_MS);
  expect(asked).toHaveLength(2);
  expect(searchBox().value).toBe("bob");
});

test("quick changes build on each other, even as earlier ones arrive", async () => {
  const { asked, commit } = await renderDeferred();

  await choose("Status", "Suspended");
  await choose("Email verification", "Not verified");
  expect(asked.at(-1)).toBe(`${BASE}?status=suspended&verified=false`);

  await commit(asked[0]);
  await choose("Plan", "Pro");
  expect(asked.at(-1)).toBe(
    `${BASE}?status=suspended&verified=false&plan=individual_pro`,
  );
});

test("an address from elsewhere replaces what was still on its way", async () => {
  const { asked } = await renderDeferred();

  await choose("Status", "Suspended");
  await act(async () => address.set("verified=true"));
  await choose("Plan", "Pro");
  expect(asked.at(-1)).toBe(`${BASE}?verified=true&plan=individual_pro`);
});

test.each([
  [
    "reset to where it started",
    async () => {
      await click(button("Reset"));
    },
  ],
  [
    "overtaken by a later change",
    async (commit: () => Promise<void>) => {
      await choose("Status", "Suspended");
      await commit();
    },
  ],
])(
  "a search that never arrived (%s) does not hide a later visit to it",
  async (_, supersede) => {
    const { asked, commit } = await renderDeferred();
    await type("al");
    await wait(ADMIN_SEARCH_DEBOUNCE_MS);
    await supersede(commit);
    await act(async () => address.set(""));
    const before = asked.length;

    // Typed on since, then the old search is visited from history or a link.
    await type("zed");
    await act(async () => address.set("q=al"));
    await wait(ADMIN_SEARCH_DEBOUNCE_MS);
    expect(searchBox().value).toBe("al");
    expect(asked).toHaveLength(before);
  },
);

test("a page past the end does not override a change still on its way", async () => {
  const first = deferred<AdminUserListResponse>();
  api.listAdminUsers.mockReturnValueOnce(first.promise);
  const { asked } = deferRouter();
  await render("page=9");

  await choose("Status", "Suspended");
  await act(async () => {
    first.resolve(response([], { total: 25, page: 9 }));
  });
  await flush(2);

  expect(asked).toEqual([`${BASE}?status=suspended`]);
});

test("asking for the same address again leaves nothing to wait for", async () => {
  const { asked, commit } = await renderDeferred();

  // Page 2, page 3, back to page 2; only the last one commits.
  await click(labelled("Next page")!);
  await click(labelled("Next page")!);
  await click(labelled("Previous page")!);
  expect(asked).toEqual([`${BASE}?page=2`, `${BASE}?page=3`, `${BASE}?page=2`]);

  // Fewer users by now: a settled list moves to the last page.
  api.listAdminUsers.mockResolvedValue(response([], { total: 15, page: 2 }));
  await commit();
  await flush(2);
  expect(asked.at(-1)).toBe(BASE);
});
