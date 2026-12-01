"use client";

import * as React from "react";

/**
 * One page of an admin list, loaded again whenever `fetch` changes. The latest
 * load wins, and after unmount nothing applies. After a failed page change `data`
 * still holds the previous page, so callers check `error` first.
 */
export function useAdminPage<
  R extends { items: unknown[]; total: number; pageSize: number },
>({
  page,
  fetch,
  onPastEnd,
}: {
  /** The page asked for. */
  page: number;
  /** Memoized; a new identity reloads. */
  fetch: () => Promise<R>;
  /** The answer was empty because `page` is past the end. Stay busy. */
  onPastEnd: (lastPage: number) => void;
}) {
  const [data, setData] = React.useState<R | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState<unknown>(null);
  // The latest load; an older one that answers after it is dropped.
  const request = React.useRef(0);
  const mounted = React.useRef(false);
  // What is asked for now. A `reload` held across a slow action must not load
  // what was asked for before it, and a new `onPastEnd` alone does not reload.
  const latest = React.useRef({ page, fetch, onPastEnd });
  React.useEffect(() => {
    latest.current = { page, fetch, onPastEnd };
  }, [page, fetch, onPastEnd]);

  const reload = React.useCallback(async () => {
    // A caller may ask after leaving, such as when a slow action finishes.
    if (!mounted.current) return;
    const { page, fetch } = latest.current;
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch();
      if (id !== request.current) return;
      const lastPage = Math.ceil(response.total / response.pageSize);
      if (response.items.length === 0 && lastPage > 0 && page > lastPage) {
        latest.current.onPastEnd(lastPage);
        return;
      }
      setData(response);
    } catch (caught) {
      if (id !== request.current) return;
      setError(caught);
    }
    setBusy(false);
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    void reload();
    // After leaving the page, a late answer must not move the address.
    return () => {
      mounted.current = false;
      request.current += 1;
    };
  }, [fetch, page, reload]);

  /** Changes the page shown without loading it, such as for a saved row. */
  const update = React.useCallback((change: (data: R) => R) => {
    setData((current) => current && change(current));
  }, []);

  return { data, busy, error, reload, update };
}
