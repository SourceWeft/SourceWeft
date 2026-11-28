import { BookstackError } from "./errors";

/**
 * Turns a connector's selection (kind-qualified ids of books, chapters and
 * single pages) into the concrete lists a scan must read. An empty selection
 * means every visible page. Narrower selections inside a selected book or
 * chapter are kept as they are: the scan reads each list it is asked for and
 * deduplicates by page id, so a redundant selection costs a request at most.
 * Nothing here issues a request.
 */

export type SelectionItem = { id: string; kind: string };

export type SelectionScope = {
  /** List every visible page (an empty selection). */
  all: boolean;
  /** Selected book ids, unique and ascending (empty when `all`). */
  bookIds: number[];
  /** Selected chapter ids, unique and ascending (empty when `all`). */
  chapterIds: number[];
  /** Selected page ids, unique and ascending (empty when `all`). */
  pageIds: number[];
};

const ID_PATTERN = /^(book|chapter|page):([1-9][0-9]{0,9})$/;

type Kind = "book" | "chapter" | "page";

/** Parses one selection id, requiring the declared `kind` to match the prefix
 * (the config schema enforces this; the scan never trusts less). */
function parse(item: SelectionItem): { kind: Kind; id: number } {
  const match = ID_PATTERN.exec(item.id);
  if (match === null) throw new BookstackError("CONFIG_INVALID");
  const kind = match[1] as Kind;
  if (item.kind !== kind) throw new BookstackError("CONFIG_INVALID");
  return { kind, id: Number(match[2]) };
}

const ascending = (set: Set<number>): number[] =>
  [...set].sort((a, b) => a - b);

export function resolveScope(items: SelectionItem[]): SelectionScope {
  if (items.length === 0) {
    return { all: true, bookIds: [], chapterIds: [], pageIds: [] };
  }
  const books = new Set<number>();
  const chapters = new Set<number>();
  const pages = new Set<number>();
  for (const item of items) {
    const { kind, id } = parse(item);
    if (kind === "book") books.add(id);
    else if (kind === "chapter") chapters.add(id);
    else pages.add(id);
  }
  return {
    all: false,
    bookIds: ascending(books),
    chapterIds: ascending(chapters),
    pageIds: ascending(pages),
  };
}
