/**
 * Applies a change to a paged list's view; changing the value of anything but
 * `page` returns to page 1.
 */
export function changePagedView<View extends { page: number }>(
  view: View,
  change: Partial<View>,
): View {
  const next = { ...view, ...change };
  const unchanged = (Object.keys(change) as (keyof View)[]).every(
    (key) => key === "page" || next[key] === view[key],
  );
  return unchanged ? next : { ...next, page: 1 };
}
