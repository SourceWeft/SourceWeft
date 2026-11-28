import type {
  ConnectorDiscoveryPage,
  ConnectorItem,
} from "@sourceweft/contracts";
import type { BookstackClient, BookstackListPage } from "./client";
import { BookstackError } from "./errors";
import {
  MAX_ITEMS,
  MAX_REQUESTS,
  MAX_RETRIES,
  MAX_SCAN_RESTARTS,
  SCAN_TIMEOUT_MS,
} from "./limits";
import {
  toConnectorItem,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPageListItem,
} from "./model";
import { resolveScope, type SelectionItem } from "./selection-scope";

/** The caps one scan enforces; each defaults to the matching package limit. */
export type ScanLimits = {
  /** Distinct non-draft pages one scan may read, across all selections. */
  MAX_ITEMS: number;
  /** HTTP requests the whole scan may make (the client's counter). */
  MAX_REQUESTS: number;
  /** Wall-clock budget of the whole scan. */
  SCAN_TIMEOUT_MS: number;
  /** Times a list restarts after its total moves under it. */
  MAX_SCAN_RESTARTS: number;
};

const DEFAULTS: ScanLimits = {
  MAX_ITEMS,
  MAX_REQUESTS,
  SCAN_TIMEOUT_MS,
  MAX_SCAN_RESTARTS,
};

export type ScanSiteInput = {
  client: BookstackClient;
  /** The connector's selection (kind-qualified ids). Empty means everything. */
  items: SelectionItem[];
  /** The validated site base: the citation links are built from it. */
  siteBase: string;
  now?: () => number;
  limits?: Partial<ScanLimits>;
  signal?: AbortSignal;
};

/**
 * One discovery page plus the member-facing notices of the scan. The contract
 * has no field for notices, so they travel beside the page; the adapter logs
 * them and yields only the {@link ConnectorDiscoveryPage} part.
 */
export type BookstackScanPage = ConnectorDiscoveryPage & {
  items: ConnectorItem[];
  warnings: string[];
};

/** Shown when a cap or the deadline stopped the scan. */
export const SCAN_NARROW_WARNING =
  "The scan stopped before reading everything. Narrow your selection and sync again.";

/** Shown when a list kept changing while it was read. */
export const SCAN_UNSTABLE_WARNING =
  "The site kept changing while it was read. Nothing was removed; it will be read again at the next sync.";

type IncompleteReason = "too_large" | "timeout" | "unstable";

/** Thrown inside a scan when it must give up without raising a platform error:
 * the run then yields an empty, non-reconciling page. */
class ScanIncomplete extends Error {
  constructor(readonly reason: IncompleteReason) {
    super(reason);
    this.name = "ScanIncomplete";
  }
}

function bad(): BookstackError {
  return new BookstackError("BAD_RESPONSE");
}

/**
 * Scans the selected pages of one BookStack site and returns exactly one
 * discovery page.
 *
 * A scan that reads its whole scope cleanly is authoritative
 * (`reconcileMissing: true`): a selected book, chapter or page that is gone
 * lists nothing and its sources are archived. A scan that hits a cap or the
 * deadline, or whose lists keep changing, returns an empty, non-reconciling
 * page with a fixed warning, so the run succeeds and archives nothing. It is
 * `complete: true` like the other connectors' incomplete scans: the
 * orchestrator fails a run whose last page is not complete. Every other
 * failure (a 404 or 5xx mid-list, a malformed body, a hostile slug, a page
 * whose book or chapter is unknown, a bad token) propagates as a
 * {@link BookstackError}; nothing is skipped and half-indexed.
 */
export async function scanSite(
  input: ScanSiteInput,
): Promise<BookstackScanPage> {
  const now = input.now ?? Date.now;
  const limits: ScanLimits = { ...DEFAULTS, ...input.limits };
  const { client, siteBase, signal } = input;
  const scope = resolveScope(input.items);
  const deadline = now() + limits.SCAN_TIMEOUT_MS;

  /** Checked before every client call so the caps bound the whole scan. One
   * call may send its request plus {@link MAX_RETRIES} retries, so that much
   * headroom is kept: the client's own hard ceiling is never reached mid-call. */
  function budget(): void {
    signal?.throwIfAborted();
    if (now() >= deadline) throw new ScanIncomplete("timeout");
    if (client.requestCount() + MAX_RETRIES + 1 > limits.MAX_REQUESTS) {
      throw new ScanIncomplete("too_large");
    }
  }

  let firstCall = true;

  /** A client call under the budget. The client has its own hard ceiling on
   * requests, checked before it sends anything: a TOO_LARGE that arrives
   * without the request counter having moved is that ceiling (an oversized
   * response moves the counter first), and ends the scan incomplete instead of
   * failing it. The client reads `books` as its probe route, so a 404 or a
   * non-JSON body on any list after the scan's first request surfaces from it
   * as `NOT_A_BOOKSTACK_SITE`; a site that already answered once is BookStack,
   * so that is a malformed answer (`BAD_RESPONSE`) there. Only the first
   * request may keep `NOT_A_BOOKSTACK_SITE`. */
  async function call<T>(fn: () => Promise<T>): Promise<T> {
    budget();
    const isFirst = firstCall;
    firstCall = false;
    const before = client.requestCount();
    try {
      return await fn();
    } catch (error) {
      if (
        !isFirst &&
        error instanceof BookstackError &&
        error.code === "NOT_A_BOOKSTACK_SITE"
      ) {
        throw bad();
      }
      if (
        error instanceof BookstackError &&
        error.code === "TOO_LARGE" &&
        client.requestCount() === before
      ) {
        throw new ScanIncomplete("too_large");
      }
      throw error;
    }
  }

  /**
   * Reads one list by `offset` until its `total`. A read is authoritative only
   * when `total` is unchanged between its first and last request and at least
   * that many rows arrived (a site that reports a total it never delivers must
   * not reconcile). Either inconsistency restarts the list, at most
   * {@link ScanLimits.MAX_SCAN_RESTARTS} times; a list that never settles is an
   * unstable scan. `counted` marks the rows that count toward the item cap,
   * which is checked as the rows arrive so an oversized list stops early.
   */
  async function readList<T>(
    fetchPage: (offset: number) => Promise<BookstackListPage<T>>,
    counted?: (row: T) => boolean,
  ): Promise<T[]> {
    for (let attempt = 0; attempt <= limits.MAX_SCAN_RESTARTS; attempt += 1) {
      const rows: T[] = [];
      let offset = 0;
      let firstTotal: number | null = null;
      let lastTotal = 0;
      let countedRows = 0;
      for (;;) {
        const at = offset;
        const response = await call(() => fetchPage(at));
        firstTotal ??= response.total;
        lastTotal = response.total;
        rows.push(...response.items);
        if (counted) {
          countedRows += response.items.filter(counted).length;
          if (countedRows > limits.MAX_ITEMS) {
            throw new ScanIncomplete("too_large");
          }
        }
        offset += response.items.length;
        if (response.items.length === 0 || offset >= response.total) break;
      }
      if (lastTotal === firstTotal && rows.length >= lastTotal) return rows;
    }
    throw new ScanIncomplete("unstable");
  }

  /** Every non-draft page seen, de-duplicated by id across lists. */
  const found = new Map<number, BookstackPageListItem>();
  /** Every page id seen in any list, drafts included. */
  const seen = new Set<number>();
  function admit(row: BookstackPageListItem): void {
    seen.add(row.id);
    if (row.draft) return;
    found.set(row.id, row);
    if (found.size > limits.MAX_ITEMS) throw new ScanIncomplete("too_large");
  }

  const isNotDraft = (row: BookstackPageListItem): boolean => !row.draft;

  /** Reads one page list and checks that every row belongs to the selection
   * that asked for it: a site that ignores a filter must not widen the scope. */
  async function readPages(
    filter: { bookId?: number; chapterId?: number; pageId?: number },
    belongs: (row: BookstackPageListItem) => boolean,
  ): Promise<void> {
    const rows = await readList(
      (offset) => client.listPages({ offset, ...filter }),
      isNotDraft,
    );
    for (const row of rows) {
      if (!belongs(row)) throw bad();
      admit(row);
    }
  }

  async function run(): Promise<BookstackScanPage> {
    const books = new Map<number, BookstackBook>();
    for (const book of await readList((offset) => client.listBooks(offset))) {
      books.set(book.id, book);
    }
    const chapters = new Map<number, BookstackChapter>();
    for (const chapter of await readList((offset) =>
      client.listChapters(offset),
    )) {
      chapters.set(chapter.id, chapter);
    }

    if (scope.all) {
      await readPages({}, () => true);
    } else {
      for (const bookId of scope.bookIds) {
        await readPages({ bookId }, (row) => row.bookId === bookId);
      }
      for (const chapterId of scope.chapterIds) {
        await readPages({ chapterId }, (row) => row.chapterId === chapterId);
      }
      for (const pageId of scope.pageIds) {
        // Already read through a book or chapter (or a draft): no request.
        if (seen.has(pageId)) continue;
        await readPages({ pageId }, (row) => row.id === pageId);
      }
    }

    const items: ConnectorItem[] = [];
    const ordered = [...found.values()].sort((a, b) => a.id - b.id);
    for (const page of ordered) {
      // A book or chapter that the lists do not know (a permission changed
      // while the scan ran) is never guessed.
      const book = books.get(page.bookId);
      if (book === undefined) throw bad();
      let chapter: BookstackChapter | null = null;
      if (page.chapterId !== null) {
        chapter = chapters.get(page.chapterId) ?? null;
        if (chapter === null) throw bad();
      }
      items.push(toConnectorItem({ page, book, chapter }, siteBase));
    }
    return {
      items,
      complete: true,
      reconcileMissing: true,
      checkpoint: null,
      warnings: [],
    };
  }

  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ScanIncomplete)) throw error;
    return {
      items: [],
      complete: true,
      reconcileMissing: false,
      checkpoint: null,
      warnings: [
        error.reason === "unstable"
          ? SCAN_UNSTABLE_WARNING
          : SCAN_NARROW_WARNING,
      ],
    };
  }
}
