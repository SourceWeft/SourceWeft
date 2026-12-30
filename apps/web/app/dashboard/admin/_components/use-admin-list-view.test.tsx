// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** The address bar. `replace` only records; `set` is the commit. */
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
    usePathname: () => "/list",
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

import { useAdminListView } from "./use-admin-list-view";
import { mount, unmountAll } from "@/test/react";

type View = { page: number; other: number };

const codec = {
  parse: (search: URLSearchParams): View => ({
    page: Number(search.get("page") ?? 1),
    other: Number(search.get("other") ?? 1),
  }),
  toSearch: (view: View) => {
    const search = new URLSearchParams();
    if (view.page !== 1) search.set("page", String(view.page));
    if (view.other !== 1) search.set("other", String(view.other));
    return search.toString();
  },
  change: (view: View, change: Partial<View>): View => ({
    ...view,
    ...change,
  }),
};

beforeEach(() => {
  address.search = "";
});

afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
});

async function render() {
  let state!: ReturnType<typeof useAdminListView<View>>;
  function Harness() {
    state = useAdminListView(codec);
    return null;
  }
  await mount(<Harness />);
  return () => state;
}

const asked = () => router.replace.mock.calls.map(([url]) => url);

test("two changes in the same tick both reach the address", async () => {
  const state = await render();

  await act(async () => {
    state().apply({ page: 2 });
    state().apply({ other: 3 });
  });

  expect(asked()).toEqual(["/list?page=2", "/list?page=2&other=3"]);
  expect(state().requested).toEqual({ page: 2, other: 3 });
});

test("a change in the same tick as `go` builds on it", async () => {
  const state = await render();

  await act(async () => {
    state().go({ page: 4, other: 1 });
    state().apply({ other: 2 });
  });

  expect(asked().at(-1)).toBe("/list?page=4&other=2");
});

test("after an address from elsewhere, a change builds on that address", async () => {
  const state = await render();
  await act(async () => state().apply({ page: 2 }));

  await act(async () => address.set("other=5"));
  await act(async () => state().apply({ page: 3 }));

  expect(asked().at(-1)).toBe("/list?page=3&other=5");
});
