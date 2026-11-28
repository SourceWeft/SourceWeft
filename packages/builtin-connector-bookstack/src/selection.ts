import type {
  ConnectorSelectionBrowseResult,
  ConnectorSelectionDescribeItem,
  ConnectorSelectionDescribeResult,
  ConnectorSelectionEntry,
  ConnectorSelectionSearchResult,
} from "@sourceweft/contracts";
import { invalidRequestError } from "./adapter-error";
import type { BookstackClient, BookstackListPage } from "./client";
import { BookstackError } from "./errors";
import { ACTION_DEADLINE_MS, MAX_BROWSE_ENTRIES } from "./limits";
import {
  isoOf,
  titleOf,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPageListItem,
} from "./model";

/** The contract's bound on an entry name. */
const NAME_MAX = 1024;
/** The search query bound (matches the contribution's `maxLength`). */
const QUERY_MAX = 200;
/** The cursor bound (matches the contribution's `maxLength`). */
const CURSOR_MAX = 4096;
/** The describe `ids` bound (matches the contribution's `maxItems`). */
const DESCRIBE_MAX_IDS = 100;
/** Matches one search request keeps per kind. */
const SEARCH_MAX_PER_KIND = 100;
/** List requests one browse call may spend looking for the next entries (a
 * book whose pages mostly sit in chapters lists few of them directly). A
 * result can therefore be empty or short while `hasMore` is true: the UI must
 * keep following the cursor. */
const MAX_BROWSE_READS = 4;
/** Past this a cursor can never be valid (500 rows a page, 100,000 pages are
 * far beyond the item caps of a scan). */
const MAX_OFFSET = 10_000_000;

/** A browse container: only a book or a chapter can be opened. */
const CONTAINER_ID = /^(book|chapter):([1-9][0-9]{0,9})$/;
const DESCRIBE_ID = /^(book|chapter|page):([1-9][0-9]{0,9})$/;

/** What every selection action receives: a client and the request as the
 * platform validated it. The deadline is the action's wall-clock ceiling; the
 * adapter also aborts the client's signal when it passes, so a request in
 * flight is cancelled. Both seams exist for tests. */
export type SelectionContext = {
  client: BookstackClient;
  request: Record<string, unknown>;
  now?: () => number;
  deadlineMs?: number;
};

const truncate = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A fixed-message failure for a site that answers against its own filter. */
const bad = (): BookstackError => new BookstackError("BAD_RESPONSE");

/**
 * Starts the action's clock and returns the check each request must pass: once
 * the deadline has passed the action ends with the same error an unreachable
 * site gives (the client reports its own aborted requests that way).
 */
function startClock(context: SelectionContext): () => void {
  const now = context.now ?? Date.now;
  const deadline = now() + (context.deadlineMs ?? ACTION_DEADLINE_MS);
  return () => {
    if (now() >= deadline) throw new BookstackError("SITE_UNREACHABLE");
  };
}

function encodeCursor(value: Record<string, number>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/**
 * Strict inverse of {@link encodeCursor}: exactly the named integer fields,
 * each within its bound, nothing else. An empty or absent cursor is `null`.
 */
function decodeCursor(
  cursor: unknown,
  fields: Record<string, { min: number; max: number }>,
): Record<string, number> | null {
  if (cursor === undefined || cursor === "") return null;
  if (typeof cursor !== "string" || cursor.length > CURSOR_MAX) {
    throw invalidRequestError();
  }
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.toString("base64url") !== cursor) throw invalidRequestError();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalidRequestError();
  }
  const names = Object.keys(fields);
  if (!isRecord(parsed) || Object.keys(parsed).length !== names.length) {
    throw invalidRequestError();
  }
  const out: Record<string, number> = {};
  for (const name of names) {
    const value = parsed[name];
    const bound = fields[name] as { min: number; max: number };
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < bound.min ||
      value > bound.max
    ) {
      throw invalidRequestError();
    }
    out[name] = value;
  }
  return out;
}

// ---------------------------------------------------------------- entries

const bookEntry = (book: BookstackBook): ConnectorSelectionEntry => ({
  id: `book:${book.id}`,
  kind: "book",
  name: truncate(titleOf(book), NAME_MAX),
  detail: null,
  selectable: true,
  expandable: true,
  disabledReason: null,
  size: null,
  modifiedAt: null,
});

const chapterEntry = (chapter: BookstackChapter): ConnectorSelectionEntry => ({
  id: `chapter:${chapter.id}`,
  kind: "chapter",
  name: truncate(titleOf(chapter), NAME_MAX),
  detail: null,
  selectable: true,
  expandable: true,
  disabledReason: null,
  size: null,
  modifiedAt: null,
});

const pageEntry = (page: BookstackPageListItem): ConnectorSelectionEntry => ({
  id: `page:${page.id}`,
  kind: "page",
  name: truncate(titleOf(page), NAME_MAX),
  detail: null,
  selectable: true,
  // A page is a leaf.
  expandable: false,
  disabledReason: null,
  size: null,
  modifiedAt: isoOf(page.updatedAt),
});

// ----------------------------------------------------------------- browse

type Window = {
  entries: ConnectorSelectionEntry[];
  /** The offset of the first row not consumed. */
  next: number;
  /** Rows may remain at `next`. */
  more: boolean;
};

/**
 * Reads a list from `offset`, turning rows into entries until `capacity`
 * entries are held, the list ends, or {@link MAX_BROWSE_READS} requests are
 * spent. `take` returns the entry of a row, or `null` for a row that is not
 * listed here (a draft, a page inside a chapter), and throws for a row that
 * does not belong in the list at all. Only rows that were looked at are
 * consumed, so a result that fills up resumes exactly where it stopped. An
 * empty answer ends the walk even when the site claims more, so a site that
 * promises more than it serves cannot loop the caller.
 */
async function readWindow<T>(
  check: () => void,
  fetchPage: (offset: number) => Promise<BookstackListPage<T>>,
  offset: number,
  capacity: number,
  take: (row: T) => ConnectorSelectionEntry | null,
): Promise<Window> {
  const entries: ConnectorSelectionEntry[] = [];
  let at = offset;
  if (capacity <= 0) return { entries, next: at, more: true };
  for (let reads = 0; reads < MAX_BROWSE_READS; reads += 1) {
    check();
    const page = await fetchPage(at);
    let consumed = 0;
    for (const row of page.items) {
      const entry = take(row);
      if (entry !== null) {
        if (entries.length >= capacity) {
          return { entries, next: at + consumed, more: true };
        }
        entries.push(entry);
      }
      consumed += 1;
    }
    at += consumed;
    if (page.items.length === 0 || at >= page.total) {
      return { entries, next: at, more: false };
    }
  }
  return { entries, next: at, more: true };
}

type Container = {
  container: ConnectorSelectionBrowseResult["container"];
  breadcrumbs: ConnectorSelectionBrowseResult["breadcrumbs"];
};

function parseContainerId(
  value: unknown,
): { kind: "book" | "chapter"; id: number } | null {
  if (value === undefined || value === null) return null;
  const match = typeof value === "string" ? CONTAINER_ID.exec(value) : null;
  // The backend does not evaluate the schema's `anyOf` for this property, so
  // the adapter is the only check: a page is a leaf and nothing else opens.
  if (match === null) throw new BookstackError("CONFIG_INVALID");
  return { kind: match[1] as "book" | "chapter", id: Number(match[2]) };
}

/**
 * `bookstack.browse`: the root lists the site's books; a book lists its
 * chapters and then the pages that sit directly in it; a chapter lists its
 * pages. Books and chapters are containers, pages are leaves, and drafts are
 * never listed. One call returns at most {@link MAX_BROWSE_ENTRIES} entries and
 * continues through an opaque cursor, so nothing is silently cut. Every row is
 * checked against the container that asked for it: a site that ignores a
 * filter cannot widen what a container lists.
 */
export async function browseSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionBrowseResult> {
  const { client, request } = context;
  const check = startClock(context);
  const target = parseContainerId(request.containerId);
  const done = (
    container: Container,
    window: { entries: ConnectorSelectionEntry[]; more: boolean },
    cursor: Record<string, number>,
  ): ConnectorSelectionBrowseResult => ({
    ...container,
    entries: window.entries,
    cursor: window.more ? encodeCursor(cursor) : "",
    hasMore: window.more,
    helpLink: null,
  });

  if (target === null) {
    const decoded = decodeCursor(request.cursor, {
      o: { min: 0, max: MAX_OFFSET },
    });
    const window = await readWindow(
      check,
      (offset) => client.listBooks(offset),
      decoded?.o ?? 0,
      MAX_BROWSE_ENTRIES,
      bookEntry,
    );
    return done({ container: null, breadcrumbs: [] }, window, {
      o: window.next,
    });
  }

  if (target.kind === "book") {
    const decoded = decodeCursor(request.cursor, {
      s: { min: 0, max: 1 },
      o: { min: 0, max: MAX_OFFSET },
    });
    check();
    const book = await client.getBook(target.id);
    if (book === null) throw invalidRequestError();
    const container: Container = {
      container: {
        id: `book:${book.id}`,
        kind: "book",
        name: truncate(titleOf(book), NAME_MAX),
        detail: null,
      },
      breadcrumbs: [],
    };
    let phase = decoded?.s ?? 0;
    let offset = decoded?.o ?? 0;
    const entries: ConnectorSelectionEntry[] = [];
    if (phase === 0) {
      const chapters = await readWindow(
        check,
        (at) => client.listChapters(at, { bookId: target.id }),
        offset,
        MAX_BROWSE_ENTRIES,
        (chapter) => {
          if (chapter.bookId !== target.id) throw bad();
          return chapterEntry(chapter);
        },
      );
      entries.push(...chapters.entries);
      if (chapters.more) {
        return done(
          container,
          { entries, more: true },
          {
            s: 0,
            o: chapters.next,
          },
        );
      }
      // The chapters are done; the pages directly in the book follow.
      phase = 1;
      offset = 0;
    }
    const pages = await readWindow(
      check,
      (at) => client.listPages({ offset: at, bookId: target.id }),
      offset,
      MAX_BROWSE_ENTRIES - entries.length,
      (page) => {
        if (page.bookId !== target.id) throw bad();
        // Pages inside a chapter are listed under it; a draft is never listed.
        if (page.chapterId !== null || page.draft) return null;
        return pageEntry(page);
      },
    );
    entries.push(...pages.entries);
    return done(
      container,
      { entries, more: pages.more },
      {
        s: 1,
        o: pages.next,
      },
    );
  }

  const decoded = decodeCursor(request.cursor, {
    o: { min: 0, max: MAX_OFFSET },
  });
  check();
  const chapter = await client.getChapter(target.id);
  if (chapter === null) throw invalidRequestError();
  check();
  const book = await client.getBook(chapter.bookId);
  if (book === null) throw invalidRequestError();
  const window = await readWindow(
    check,
    (at) => client.listPages({ offset: at, chapterId: target.id }),
    decoded?.o ?? 0,
    MAX_BROWSE_ENTRIES,
    (page) => {
      if (page.chapterId !== target.id) throw bad();
      return page.draft ? null : pageEntry(page);
    },
  );
  return done(
    {
      container: {
        id: `chapter:${chapter.id}`,
        kind: "chapter",
        name: truncate(titleOf(chapter), NAME_MAX),
        detail: null,
      },
      breadcrumbs: [
        { id: `book:${book.id}`, name: truncate(titleOf(book), NAME_MAX) },
      ],
    },
    window,
    { o: window.next },
  );
}

// ----------------------------------------------------------------- search

/**
 * `bookstack.search`: books, chapters and pages whose name contains the query,
 * as kind-qualified entries (books first). Each kind is one request and keeps
 * its first {@link SEARCH_MAX_PER_KIND} matches, so a search is short and
 * complete in itself and has no cursor. The name filter is built (and its
 * `%`, `_` and `\` escaped, so the text is literal) by the client.
 */
export async function searchSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionSearchResult> {
  const { client, request } = context;
  const query = request.query;
  if (typeof query !== "string") throw invalidRequestError();
  const text = query.trim();
  if (text.length < 1 || text.length > QUERY_MAX) throw invalidRequestError();
  // A search never continues, so it never hands out a cursor to come back to.
  if (request.cursor !== undefined && request.cursor !== "") {
    throw invalidRequestError();
  }
  const check = startClock(context);

  check();
  const books = await client.listBooks(0, { nameLike: text });
  check();
  const chapters = await client.listChapters(0, { nameLike: text });
  check();
  const pages = await client.listPages({ offset: 0, nameLike: text });

  const entries: ConnectorSelectionEntry[] = [
    ...books.items.slice(0, SEARCH_MAX_PER_KIND).map(bookEntry),
    ...chapters.items.slice(0, SEARCH_MAX_PER_KIND).map(chapterEntry),
    // Drafts are dropped before the cut, so they never use up the quota.
    ...pages.items
      .filter((page) => !page.draft)
      .slice(0, SEARCH_MAX_PER_KIND)
      .map(pageEntry),
  ];
  return { entries, cursor: "", hasMore: false };
}

// --------------------------------------------------------------- describe

function parseDescribeIds(
  request: Record<string, unknown>,
): Array<{ id: string; kind: "book" | "chapter" | "page"; number: number }> {
  const raw = request.ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > DESCRIBE_MAX_IDS) {
    throw invalidRequestError();
  }
  const ids: Array<{
    id: string;
    kind: "book" | "chapter" | "page";
    number: number;
  }> = [];
  const seen = new Set<string>();
  for (const id of raw) {
    const match = typeof id === "string" ? DESCRIBE_ID.exec(id) : null;
    if (match === null) throw invalidRequestError();
    if (seen.has(id as string)) continue;
    seen.add(id as string);
    ids.push({
      id: id as string,
      kind: match[1] as "book" | "chapter" | "page",
      number: Number(match[2]),
    });
  }
  return ids;
}

const describeItem = (
  id: string,
  kind: string,
  name: string,
): ConnectorSelectionDescribeItem => ({
  id,
  kind,
  name: truncate(name, NAME_MAX),
  detail: null,
  exists: true,
  meta: {},
});

/** Up to this many distinct page ids are looked up one by one (a request each
 * through the list filtered to the id); more are found by walking the list. */
const PAGE_LOOKUP_MAX = 20;

/**
 * Finds the `wanted` ids in a list sorted by id (the client always asks for
 * `sort=+id`, 500 rows a request) and returns the rows it met. It stops as
 * soon as every id is found, the rows have passed the highest wanted id, the
 * list is exhausted, or an answer is empty (a site that promises more than it
 * serves cannot loop it). An id that is not found is unknown to the token's
 * user. The cost is a few requests however many ids are wanted.
 */
async function findByIds<T extends { id: number }>(
  check: () => void,
  fetchPage: (offset: number) => Promise<BookstackListPage<T>>,
  wanted: ReadonlySet<number>,
): Promise<Map<number, T>> {
  const found = new Map<number, T>();
  if (wanted.size === 0) return found;
  const highest = Math.max(...wanted);
  let offset = 0;
  for (;;) {
    check();
    const page = await fetchPage(offset);
    for (const row of page.items) {
      if (wanted.has(row.id)) found.set(row.id, row);
    }
    offset += page.items.length;
    const last = page.items.at(-1);
    if (
      found.size >= wanted.size ||
      last === undefined ||
      offset >= page.total ||
      last.id >= highest
    ) {
      return found;
    }
  }
}

/**
 * `bookstack.describe`: kind-qualified ids to names, in request order, each id
 * once. The web client sends up to 100 ids in one call and the request gap
 * between two requests is 400 ms, so the cost must not grow with the id
 * count: books and chapters are found in one paged read of their list each,
 * and pages the same way when more than {@link PAGE_LOOKUP_MAX} are asked
 * (otherwise each is one lookup through the list filtered to its id). A page
 * body is never downloaded. An id the site does not know, that the token's
 * user cannot see, or that is a draft is omitted.
 */
export async function describeSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionDescribeResult> {
  const { client, request } = context;
  const ids = parseDescribeIds(request);
  const check = startClock(context);

  const numbersOf = (kind: string): Set<number> =>
    new Set(ids.filter((id) => id.kind === kind).map((id) => id.number));

  const books = await findByIds(
    check,
    (offset) => client.listBooks(offset),
    numbersOf("book"),
  );
  const chapters = await findByIds(
    check,
    (offset) => client.listChapters(offset),
    numbersOf("chapter"),
  );
  const wantedPages = numbersOf("page");
  const pages = new Map<number, BookstackPageListItem>();
  if (wantedPages.size > PAGE_LOOKUP_MAX) {
    const walked = await findByIds(
      check,
      (offset) => client.listPages({ offset }),
      wantedPages,
    );
    for (const [number, page] of walked) pages.set(number, page);
  } else {
    for (const number of wantedPages) {
      check();
      const { items: rows } = await client.listPages({
        offset: 0,
        pageId: number,
      });
      const page = rows.find((row) => row.id === number);
      if (page !== undefined) pages.set(number, page);
    }
  }

  const items: ConnectorSelectionDescribeItem[] = [];
  for (const { id, kind, number } of ids) {
    let name: string | null = null;
    if (kind === "book") {
      const book = books.get(number);
      if (book !== undefined) name = titleOf(book);
    } else if (kind === "chapter") {
      const chapter = chapters.get(number);
      if (chapter !== undefined) name = titleOf(chapter);
    } else {
      const page = pages.get(number);
      if (page !== undefined && !page.draft) name = titleOf(page);
    }
    if (name !== null) items.push(describeItem(id, kind, name));
  }
  return { items };
}
