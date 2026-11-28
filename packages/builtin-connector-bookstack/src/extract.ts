import {
  ConnectorItemSkipError,
  type ConnectorExtractedContent,
} from "@sourceweft/contracts";
import type { BookstackClient } from "./client";
import { BookstackError } from "./errors";
import { toConnectorItem } from "./model";
import type { BookstackBook, BookstackChapter } from "./model";
import { renderContent } from "./render";

export type ExtractBookstackPageInput = {
  client: BookstackClient;
  /** `bookstack:page:<id>`, the id being one to ten digits without a leading 0. */
  externalId: string;
  /** The validated site base, as given to the scan. */
  siteBase: string;
  /** Cap on the Markdown length; defaults to the package limit. */
  maxChars?: number;
  signal?: AbortSignal;
};

const EXTERNAL_ID = /^bookstack:page:([1-9][0-9]{0,9})$/;

/**
 * One read of the item's page, book or chapter. Extract always runs after a
 * scan proved the site is BookStack, and none of its requests is the probe, so:
 *
 * - a 200 body that is not JSON (a maintenance or login page in the middle of
 *   a sync) arrives from the client as `NOT_A_BOOKSTACK_SITE` and is a
 *   malformed answer here: `BAD_RESPONSE`;
 * - a 403 (`NO_API_ACCESS`) is an item-level refusal, so the item is skipped.
 *   The scan has already proved the token has API access, so a mass
 *   NO_API_ACCESS-as-skip can only happen between the scan and the extract
 *   (the permission was revoked in that window); the next scan fails with
 *   `NO_API_ACCESS` and reports it.
 *
 * Anything else is rethrown.
 */
async function readable<T>(read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof BookstackError) {
      if (error.code === "NO_API_ACCESS") return null;
      if (error.code === "NOT_A_BOOKSTACK_SITE") {
        throw new BookstackError("BAD_RESPONSE");
      }
    }
    throw error;
  }
}

/**
 * Re-reads one page and renders it as Markdown.
 *
 * The page, then its book and (when it has one) its chapter are read: the book
 * and chapter supply the names and the book slug that the content hash and the
 * citation link need. The `contentHash` comes from the same function the scan
 * uses over the same fields, so an unchanged page hashes identically in both
 * and a page edited since the scan returns the new hash. A page that is gone
 * or that the token cannot read (404, 403), a draft, or a page whose book or
 * chapter is gone or unreadable is skipped as unreadable; the next scan
 * reconciles it. Every other failure (a bad token, rate limiting, a 5xx, a
 * malformed answer) aborts the run.
 */
export async function extractBookstackPage(
  input: ExtractBookstackPageInput,
): Promise<ConnectorExtractedContent> {
  const { client, siteBase, signal } = input;
  const match = EXTERNAL_ID.exec(
    typeof input.externalId === "string" ? input.externalId : "",
  );
  if (match === null) throw new BookstackError("CONFIG_INVALID");
  signal?.throwIfAborted();

  const page = await readable(() => client.getPage(Number(match[1])));
  // A draft is the author's unpublished work: never indexed, as in the scan.
  if (page === null || page.draft)
    throw new ConnectorItemSkipError("unreadable");
  signal?.throwIfAborted();

  const book: BookstackBook | null = await readable(() =>
    client.getBook(page.bookId),
  );
  if (book === null) throw new ConnectorItemSkipError("unreadable");
  signal?.throwIfAborted();

  let chapter: BookstackChapter | null = null;
  if (page.chapterId !== null) {
    const chapterId = page.chapterId;
    chapter = await readable(() => client.getChapter(chapterId));
    if (chapter === null) throw new ConnectorItemSkipError("unreadable");
    signal?.throwIfAborted();
  }

  const markdown = renderContent(
    { page, book, chapter },
    siteBase,
    input.maxChars,
  );
  return {
    item: toConnectorItem({ page, book, chapter }, siteBase),
    contentText: markdown,
    markdown,
  };
}
