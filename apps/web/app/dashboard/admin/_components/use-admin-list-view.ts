"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * The list's view as kept in the address. `router.replace` commits some time
 * after it is called, so changes build on the view last asked for, or a second
 * change would undo the first. `codec` reads and writes the view; it must not
 * change between renders (a module constant).
 */
export function useAdminListView<View extends { page: number }>(codec: {
  parse: (search: URLSearchParams) => View;
  toSearch: (view: View) => string;
  change: (view: View, change: Partial<View>) => View;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // Rewritten from the parsed view, so unrelated parameters do not reload.
  const address = codec.toSearch(codec.parse(useSearchParams()));

  const [navigation, setNavigation] = React.useState({
    /** The address as last seen. */
    address,
    /** Addresses asked for and not yet seen, oldest first. */
    asked: [] as string[],
    /** Counts the addresses that came from elsewhere: back, forward, a link. */
    revision: 0,
  });
  if (navigation.address !== address) {
    const index = navigation.asked.indexOf(address);
    setNavigation({
      address,
      // Ours: those asked before it were overtaken. Not ours: all of them were.
      asked: index < 0 ? [] : navigation.asked.slice(index + 1),
      revision: navigation.revision + (index < 0 ? 1 : 0),
    });
  }
  const latest = navigation.asked.at(-1) ?? navigation.address;

  const view = React.useMemo(
    () => codec.parse(new URLSearchParams(address)),
    [codec, address],
  );
  const requested = React.useMemo(
    () => codec.parse(new URLSearchParams(latest)),
    [codec, latest],
  );

  /** Whether a change is still on its way, for answers that arrive meanwhile. */
  const pending = React.useRef(false);
  React.useEffect(() => {
    pending.current = navigation.asked.length > 0;
  }, [navigation]);

  const go = React.useCallback(
    (next: View) => {
      const search = codec.toSearch(next);
      setNavigation((current) => ({
        ...current,
        // Going back to the address already shown changes nothing to wait for.
        // Each address is listed once, as last asked: an earlier copy would
        // outlive the commit and leave the list waiting.
        asked:
          search === current.address
            ? []
            : [...current.asked.filter((past) => past !== search), search],
      }));
      router.replace(search ? `${pathname}?${search}` : pathname, {
        scroll: false,
      });
    },
    [codec, pathname, router],
  );
  const apply = React.useCallback(
    (change: Partial<View>) => {
      const next = codec.change(requested, change);
      if (codec.toSearch(next) !== codec.toSearch(requested)) go(next);
    },
    [codec, requested, go],
  );

  return {
    view,
    requested,
    revision: navigation.revision,
    pending,
    go,
    apply,
  };
}
