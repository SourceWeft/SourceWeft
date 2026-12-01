"use client";

import * as React from "react";

/**
 * One page of an admin list, loaded again whenever `fetch` changes. The latest
 * load wins, and after unmount nothing applies.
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
  // Read when an answer arrives, so that a new callback does not reload.
  const pastEnd = React.useRef(onPastEnd);
  React.useEffect(() => {
    pastEnd.current = onPastEnd;
  }, [onPastEnd]);

  const reload = React.useCallback(async () => {
    // A caller may ask after leaving, such as when a slow action finishes.
    if (!mounted.current) return;
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch();
      if (id !== request.current) return;
      const lastPage = Math.ceil(response.total / response.pageSize);
      if (response.items.length === 0 && lastPage > 0 && page > lastPage) {
        pastEnd.current(lastPage);
        return;
      }
      setData(response);
    } catch (caught) {
      if (id !== request.current) return;
      setError(caught);
    }
    setBusy(false);
  }, [fetch, page]);

  React.useEffect(() => {
    mounted.current = true;
    void reload();
    // After leaving the page, a late answer must not move the address.
    return () => {
      mounted.current = false;
      request.current += 1;
    };
  }, [reload]);

  return { data, busy, error, reload };
}
