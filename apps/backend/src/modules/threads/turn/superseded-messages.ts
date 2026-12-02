/**
 * Keep the newest version of every message: an edit or regeneration points
 * `parentMessageId` at the version it replaces, so any message another one
 * names as its parent is superseded. Pure, so callers that must not load the
 * database (the chat export's selection, the chat-history reader) can use it.
 * Generic over the row shape: it reads only `id` and `parentMessageId`, so any
 * message-like list (a full `MessageRecord`, or a reader's narrow projection)
 * keeps its own element type through the filter.
 */
export function collapseSupersededMessages<
  T extends { id: string; parentMessageId: string | null },
>(items: T[]): T[] {
  const supersededIds = new Set(
    items
      .map((item) => item.parentMessageId)
      .filter(
        (value): value is string =>
          typeof value === "string" && value.length > 0,
      ),
  );

  return items.filter((item) => !supersededIds.has(item.id));
}
