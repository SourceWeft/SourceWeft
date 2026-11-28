import { createHash } from "node:crypto";
import type { ConnectorItem } from "@sourceweft/contracts";
import { BookstackError } from "./errors";
import { MAX_METADATA_TERMS } from "./limits";
import { pageUrl, siteHostOf } from "./site-url";

/**
 * The typed shape of a BookStack API answer and the parsers that turn the
 * untrusted documents into it. A parser is strict about what identifies an
 * object (its id, its parent ids, its slug and its update time) and throws a
 * fixed-message `BAD_RESPONSE` for anything that does not fit, never a partial
 * object. Text a member could mistake for structure (a name, a tag name or a
 * tag value) is collapsed to one line here. Slugs are kept as sent and are
 * checked by {@link toConnectorItem} and the renderer, which are the only
 * places one becomes a link.
 */

export type BookstackBook = { id: number; name: string; slug: string };

export type BookstackChapter = {
  id: number;
  bookId: number;
  name: string;
  slug: string;
};

export type BookstackTag = { name: string; value: string };

/** What a page list item and a page read have in common. */
type PageFields = {
  id: number;
  bookId: number;
  /** `null` for a page directly in a book (`chapter_id` 0 or null). */
  chapterId: number | null;
  /** One line, possibly empty. */
  name: string;
  slug: string;
  draft: boolean;
  template: boolean;
  /** As the site sent it. */
  createdAt: string;
  /** As the site sent it. */
  updatedAt: string;
};

/** One entry of a `pages` listing (no body, no tags). */
export type BookstackPageListItem = PageFields & {
  /**
   * The book's slug as the list reports it, or `null` when the list leaves it
   * out. Informational only: the link and the content hash use the book's own
   * slug (from the books list), never this one.
   */
  bookSlug: string | null;
};

/**
 * One page read singly. `GET pages/<id>` carries no `book_slug`, so the book's
 * slug always comes from the book itself, never from the page.
 */
export type BookstackPage = PageFields & {
  /** HTML as the site rendered it. Untrusted. */
  html: string;
  tags: BookstackTag[];
};

export type BookstackListEnvelope = { data: unknown[]; total: number };

// ------------------------------------------------------------------ text

const NAME_MAX = 1_000;
const SLUG_MAX = 1_000;
const TAG_MAX = 1_000;
const FALLBACK_TITLE = "Untitled";
/** Raw text longer than this is cut before any processing: a name is short. */
const RAW_TEXT_MAX = 20_000;
/** Tags read from one page. */
const MAX_TAGS = 1_000;

/** Truncates to `max` UTF-16 units without leaving half a surrogate pair. */
export function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/** Collapses every run of whitespace and control characters, so a value can
 * never start a new line or block. */
export function oneLine(value: string): string {
  // Whitespace and control characters collapse to one space. Bidi overrides
  // and isolates are dropped so a name cannot visually reorder its own
  // metadata; zero-width joiners stay (emoji sequences need them).
  return value
    .replace(/[؜‎‏‪-‮⁦-⁩]/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

function lineOf(value: string, max: number): string {
  return capText(oneLine(capText(value, RAW_TEXT_MAX)), max);
}

// --------------------------------------------------------------- parsers

function bad(): BookstackError {
  return new BookstackError("BAD_RESPONSE");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** BookStack ids are positive integers; a page id is at most ten digits. */
function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

const DATE_FORMAT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** A timestamp exactly as the site sent it, which must be a real instant. */
function dateText(value: unknown): string {
  if (
    typeof value !== "string" ||
    !DATE_FORMAT.test(value) ||
    Number.isNaN(new Date(value).getTime())
  ) {
    throw bad();
  }
  return value;
}

function slugOf(value: unknown): string {
  if (typeof value !== "string" || value.length > SLUG_MAX) throw bad();
  return value;
}

function nameOf(value: unknown): string {
  if (typeof value !== "string") throw bad();
  return lineOf(value, NAME_MAX);
}

export function parseBook(raw: unknown): BookstackBook {
  if (!isRecord(raw) || !isId(raw.id)) throw bad();
  return { id: raw.id, name: nameOf(raw.name), slug: slugOf(raw.slug) };
}

export function parseChapter(raw: unknown): BookstackChapter {
  if (!isRecord(raw) || !isId(raw.id) || !isId(raw.book_id)) throw bad();
  return {
    id: raw.id,
    bookId: raw.book_id,
    name: nameOf(raw.name),
    slug: slugOf(raw.slug),
  };
}

function parsePageFields(raw: unknown): PageFields {
  if (!isRecord(raw) || !isId(raw.id) || !isId(raw.book_id)) throw bad();
  const chapter = raw.chapter_id;
  let chapterId: number | null;
  if (chapter === 0 || chapter === null) chapterId = null;
  else if (isId(chapter)) chapterId = chapter;
  else throw bad();
  if (typeof raw.draft !== "boolean" || typeof raw.template !== "boolean") {
    throw bad();
  }
  return {
    id: raw.id,
    bookId: raw.book_id,
    chapterId,
    name: nameOf(raw.name),
    slug: slugOf(raw.slug),
    draft: raw.draft,
    template: raw.template,
    createdAt: dateText(raw.created_at),
    updatedAt: dateText(raw.updated_at),
  };
}

/** One entry of a `pages` listing. */
export function parsePageListItem(raw: unknown): BookstackPageListItem {
  const fields = parsePageFields(raw);
  const record = raw as Record<string, unknown>;
  // Optional: nothing is decided from it, but a present value must be a slug.
  const bookSlug =
    record.book_slug === undefined ? null : slugOf(record.book_slug);
  return { ...fields, bookSlug };
}

function parseTags(raw: unknown): BookstackTag[] {
  if (!Array.isArray(raw) || raw.length > MAX_TAGS) throw bad();
  const tags: BookstackTag[] = [];
  for (const entry of raw) {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      typeof entry.value !== "string"
    ) {
      throw bad();
    }
    const name = lineOf(entry.name, TAG_MAX);
    const value = lineOf(entry.value, TAG_MAX);
    // A tag with no name is not a label a reader can use.
    if (name !== "") tags.push({ name, value });
  }
  return tags;
}

/**
 * One page read singly (`GET pages/<id>`). Only `html` is used for the body:
 * the API's own `markdown` field (empty unless the page was written in the
 * Markdown editor) is never read.
 */
export function parsePage(raw: unknown): BookstackPage {
  const fields = parsePageFields(raw);
  const record = raw as Record<string, unknown>;
  if (typeof record.html !== "string") throw bad();
  return { ...fields, html: record.html, tags: parseTags(record.tags) };
}

/** `{ data, total }` of a list answer; the items are parsed by the caller. */
export function parseListEnvelope(body: unknown): BookstackListEnvelope {
  if (!isRecord(body) || !Array.isArray(body.data)) throw bad();
  const { total } = body;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) {
    throw bad();
  }
  return { data: body.data, total };
}

// ------------------------------------------------------------------ hash

/**
 * The page and where it lives. `tags` is optional and is used only for the
 * metadata and the rendered Markdown: a scan has list items, which carry no
 * tags, so tags are never part of the content hash.
 */
export type BookstackItemInput = {
  page: BookstackPageListItem | BookstackPage;
  book: BookstackBook;
  chapter: BookstackChapter | null;
  tags?: readonly BookstackTag[];
};

/** The page must live where the caller says it does. */
export function assertPlacement(input: BookstackItemInput): void {
  const { page, book, chapter } = input;
  if (page.bookId !== book.id) throw bad();
  if (page.chapterId === null) {
    if (chapter !== null) throw bad();
    return;
  }
  if (
    chapter === null ||
    chapter.id !== page.chapterId ||
    chapter.bookId !== book.id
  ) {
    throw bad();
  }
}

/**
 * Hex sha256 over `id | updated_at | name | slug | book_id | book name | book
 * slug | chapter_id | chapter name`, fields joined with U+0000 (it cannot occur
 * in a one-line name); the chapter fields are empty for a page directly in a
 * book. `updated_at` moves on any page edit, and renaming a book or chapter
 * changes the hash of every page in it.
 *
 * Tags are deliberately NOT hashed. The scan only has page list items, and
 * those carry no tags, so a hash that included them could never be equal
 * between the scan and the extract. A tag edit is saved with the page and moves
 * `updated_at`, so it still changes the hash. Tags are shown in the metadata
 * and the Markdown from the page read. A list item and a page read of one page
 * hash alike.
 */
export function contentHashOf(input: BookstackItemInput): string {
  assertPlacement(input);
  const { page, book, chapter } = input;
  return createHash("sha256")
    .update(
      [
        String(page.id),
        page.updatedAt,
        page.name,
        page.slug,
        String(page.bookId),
        book.name,
        book.slug,
        page.chapterId === null ? "" : String(page.chapterId),
        chapter === null ? "" : chapter.name,
      ].join("\u0000"),
    )
    .digest("hex");
}

// ------------------------------------------------------------ item build

/** The display title: never empty. */
export function titleOf(page: { name: string }): string {
  return page.name === "" ? FALLBACK_TITLE : page.name;
}

/** An instant a parser already accepted, as ISO-8601 UTC. */
export function isoOf(value: string): string {
  return new Date(value).toISOString();
}

/** The tags to show: those given, else the page read's own, else none. */
export function tagsOf(input: BookstackItemInput): readonly BookstackTag[] {
  if (input.tags !== undefined) return input.tags;
  return "tags" in input.page ? input.page.tags : [];
}

/**
 * The scan's description of one page. `externalUri` is built from the
 * validated site base and the book's and page's slugs (`LINK_INVALID` for a
 * slug that is not plain unreserved characters), never from a response URL.
 */
export function toConnectorItem(
  input: BookstackItemInput,
  siteBase: string,
): ConnectorItem {
  assertPlacement(input);
  const { page, book, chapter } = input;
  const url = pageUrl(siteBase, book.slug, page.slug);
  const metadata: Record<string, unknown> = {
    siteHost: siteHostOf(siteBase),
    bookstackId: page.id,
    bookId: book.id,
    bookName: book.name,
    bookSlug: book.slug,
  };
  if (chapter !== null) {
    metadata.chapterId = chapter.id;
    metadata.chapterName = chapter.name;
  }
  metadata.slug = page.slug;
  const tags = tagsOf(input)
    .slice(0, MAX_METADATA_TERMS)
    .map((tag) => ({ name: tag.name, value: tag.value }));
  if (tags.length > 0) metadata.tags = tags;
  metadata.createdAt = isoOf(page.createdAt);
  metadata.updatedAt = isoOf(page.updatedAt);

  return {
    externalId: `bookstack:page:${page.id}`,
    externalUri: url,
    title: titleOf(page),
    mimeType: "text/markdown",
    sizeBytes: null,
    externalUpdatedAt: new Date(page.updatedAt),
    contentHash: contentHashOf(input),
    metadata,
  };
}
