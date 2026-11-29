// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AdminUserListResponse, AdminUserSummary } from "@sourceweft/contracts";

const api = vi.hoisted(() => ({
  listAdminUsers: vi.fn(),
  getAdminUser: vi.fn(),
}));
vi.mock("../../../../../lib/admin-users", async (original) => ({
  ...(await original<typeof import("../../../../../lib/admin-users")>()),
  ...api,
}));

import { UsersAdmin, USERS_SEARCH_DEBOUNCE_MS } from "./users-admin";
import { flush, mountWithIntl, typeInto, unmountAll } from "@/test/react";

let container: HTMLDivElement;
afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
});

function user(over: Partial<AdminUserSummary> = {}): AdminUserSummary {
  return {
    id: "u1",
    email: "ada@example.com",
    name: "Ada Lovelace",
    username: "ada",
    emailVerified: true,
    createdAt: "2026-01-02T03:04:05.000Z",
    isAdmin: false,
    suspended: false,
    ...over,
  };
}

function page(
  items: AdminUserSummary[],
  nextCursor: string | null = null,
): AdminUserListResponse {
  return { items, nextCursor };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function render() {
  ({ container } = await mountWithIntl(<UsersAdmin />));
  await flush(2);
}

const loadMore = () =>
  [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Load more"),
  );

test("lists users linking to each one", async () => {
  api.listAdminUsers.mockResolvedValue(page([user()]));
  await render();
  expect(container.textContent).toContain("ada@example.com");
  expect(container.querySelector("tbody a")?.getAttribute("href")).toBe(
    "/dashboard/admin/users/u1",
  );
});

test("load more appends the next page with the cursor", async () => {
  api.listAdminUsers.mockResolvedValueOnce(page([user()], "c2"));
  await render();
  expect(api.listAdminUsers).toHaveBeenCalledWith({
    query: undefined,
    cursor: undefined,
  });

  api.listAdminUsers.mockResolvedValueOnce(
    page([user({ id: "u2", email: "bob@example.com" })], null),
  );
  await act(async () => loadMore()!.click());
  await flush(2);

  expect(api.listAdminUsers).toHaveBeenLastCalledWith({
    query: undefined,
    cursor: "c2",
  });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(container.textContent).toContain("ada@example.com");
  expect(container.textContent).toContain("bob@example.com");
  expect(loadMore()).toBeUndefined();
});

test("an empty result and a failed load each say so", async () => {
  api.listAdminUsers.mockResolvedValue(page([]));
  await render();
  expect(container.textContent).toContain("No users found");

  await unmountAll();
  api.listAdminUsers.mockRejectedValue(new Error("offline"));
  await render();
  expect(container.textContent).toContain("offline");
  expect(
    [...container.querySelectorAll("button")].some((node) =>
      node.textContent?.includes("Try again"),
    ),
  ).toBe(true);
});

test("a slow earlier search never replaces a newer one", async () => {
  vi.useFakeTimers();
  try {
    const first = deferred<AdminUserListResponse>();
    const second = deferred<AdminUserListResponse>();
    api.listAdminUsers
      .mockResolvedValueOnce(page([])) // initial load
      .mockReturnValueOnce(first.promise) // "alice"
      .mockReturnValueOnce(second.promise); // "bob"
    await render();

    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search users"]',
    )!;
    async function searchFor(text: string) {
      await act(async () => typeInto(input, text));
      await act(async () => {
        vi.advanceTimersByTime(USERS_SEARCH_DEBOUNCE_MS);
      });
    }

    await searchFor("alice");
    await searchFor("bob");
    expect(api.listAdminUsers).toHaveBeenNthCalledWith(2, {
      query: "alice",
      cursor: undefined,
    });
    expect(api.listAdminUsers).toHaveBeenNthCalledWith(3, {
      query: "bob",
      cursor: undefined,
    });

    // The newer search answers first, then the older one.
    await act(async () => {
      second.resolve(page([user({ id: "u2", email: "bob@example.com" })]));
      await flush(2);
    });
    await act(async () => {
      first.resolve(page([user({ id: "u1", email: "alice@example.com" })]));
      await flush(2);
    });

    expect(container.textContent).toContain("bob@example.com");
    expect(container.textContent).not.toContain("alice@example.com");
  } finally {
    vi.useRealTimers();
  }
});

test("a load more in flight when the search changes never appends", async () => {
  vi.useFakeTimers();
  try {
    const morePage = deferred<AdminUserListResponse>();
    const newSearch = deferred<AdminUserListResponse>();
    api.listAdminUsers
      .mockResolvedValueOnce(page([user()], "c2")) // initial, has a next page
      .mockReturnValueOnce(morePage.promise) // "load more"
      .mockReturnValueOnce(newSearch.promise); // the new search
    await render();

    // Start loading the next page, then change the search before it answers.
    await act(async () => loadMore()!.click());
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search users"]',
    )!;
    await act(async () => typeInto(input, "zed"));
    await act(async () => {
      vi.advanceTimersByTime(USERS_SEARCH_DEBOUNCE_MS);
    });

    // The new search answers first, then the stale load-more page.
    await act(async () => {
      newSearch.resolve(page([user({ id: "u3", email: "zed@example.com" })]));
      await flush(2);
    });
    await act(async () => {
      morePage.resolve(page([user({ id: "u2", email: "more@example.com" })]));
      await flush(2);
    });

    expect(container.textContent).toContain("zed@example.com");
    expect(container.textContent).not.toContain("more@example.com");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("marks suspended users", async () => {
  api.listAdminUsers.mockResolvedValue(
    page([
      user({ suspended: true }),
      user({ id: "u2", email: "bob@example.com" }),
    ]),
  );
  await render();
  const [first, second] = [...container.querySelectorAll("tbody tr")];
  expect(first!.textContent).toContain("Suspended");
  expect(second!.textContent).not.toContain("Suspended");
});
