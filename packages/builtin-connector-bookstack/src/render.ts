import {
  HTML_TO_MARKDOWN_MAX_INPUT_CHARS,
  htmlToMarkdown,
} from "@sourceweft/html-text";
import { MAX_METADATA_TERMS, MAX_TEXT_CHARS } from "./limits";
import {
  assertPlacement,
  capText,
  isoOf,
  oneLine,
  tagsOf,
  titleOf,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPage,
  type BookstackTag,
} from "./model";
import { pageUrl } from "./site-url";

const TRUNCATION_MARKER = "[Content truncated]";
const FIELD_MAX = 2_000;
const TERM_LIST_MAX = 10_000;

/** The smallest cap that still holds a heading and the truncation line. */
const MIN_MAX_CHARS = 100;

/**
 * A value as one line of inline Markdown that cannot start a block or form a
 * link, image or autolink: whitespace is collapsed (so it cannot begin a
 * heading, rule or list), and a backslash, `[`, `]`, `<` and `>` are escaped
 * (the backslash first, so an escape cannot be undone).
 */
function inline(value: string, max: number): string | null {
  const flat = capText(oneLine(value), max);
  return flat === "" ? null : flat.replace(/[\\[\]<>]/g, "\\$&");
}

function tagTerms(tags: readonly BookstackTag[]): string[] {
  const terms: string[] = [];
  for (const tag of tags.slice(0, MAX_METADATA_TERMS)) {
    const term = inline(
      tag.value === "" ? tag.name : `${tag.name}: ${tag.value}`,
      FIELD_MAX,
    );
    if (term !== null) terms.push(term);
  }
  return terms;
}

/** Cuts `text` to at most `max` characters on a line boundary after `keep`
 * characters (so the heading and metadata are kept and some body with them),
 * else hard, as a single huge line has no boundary. */
function cut(text: string, max: number, keep: number): string {
  const head = capText(text, max);
  const boundary =
    text.charCodeAt(head.length) === 10 ? head.length : head.lastIndexOf("\n");
  if (boundary > keep) return head.slice(0, boundary).trimEnd();
  return head.trimEnd();
}

export type BookstackRenderInput = {
  page: BookstackPage;
  book: BookstackBook;
  chapter: BookstackChapter | null;
  /** Overrides the page's own tags. */
  tags?: readonly BookstackTag[];
};

/**
 * Renders one page as Markdown for indexing: its name, a metadata list (book,
 * chapter when present, tags, created, updated, URL) and the body converted
 * from the site's HTML. Names, tags and dates are single lines and the link and
 * bracket syntax in them is escaped, so a hostile name or tag cannot create a
 * section or a link. The URL is built from the validated site base and the
 * slugs (`LINK_INVALID` otherwise). The API's `markdown` field is never used.
 * The result, including the final `[Content truncated]` line, fits in
 * `maxChars`.
 */
export function renderContent(
  input: BookstackRenderInput,
  siteBase: string,
  maxChars: number = MAX_TEXT_CHARS,
): string {
  if (!(maxChars >= MIN_MAX_CHARS)) {
    throw new RangeError(`maxChars must be at least ${MIN_MAX_CHARS}`);
  }
  assertPlacement(input);
  const { page, book, chapter } = input;
  const url = pageUrl(siteBase, book.slug, page.slug);
  const rows = [`- Book: ${inline(book.name, FIELD_MAX) ?? "Untitled"}`];
  if (chapter !== null) {
    rows.push(`- Chapter: ${inline(chapter.name, FIELD_MAX) ?? "Untitled"}`);
  }
  const tags = tagTerms(tagsOf(input));
  if (tags.length > 0) {
    rows.push(`- Tags: ${capText(tags.join(", "), TERM_LIST_MAX)}`);
  }
  rows.push(`- Created: ${isoOf(page.createdAt)}`);
  rows.push(`- Updated: ${isoOf(page.updatedAt)}`);
  rows.push(`- URL: ${url}`);
  const header = [
    `# ${inline(titleOf(page), FIELD_MAX) ?? "Untitled"}`,
    "",
    ...rows,
  ].join("\n");
  // The body is converted without a cap so a cut is known to have happened;
  // the converter's own input ceiling bounds the work.
  const body = htmlToMarkdown(page.html, {
    maxChars: Number.POSITIVE_INFINITY,
  });
  const full = body === "" ? header : `${header}\n\n${body}`;
  const marker = `\n\n${TRUNCATION_MARKER}`;
  // The converter ignores HTML past its input ceiling without saying so: that
  // is a truncation too, even when what it did read converts to a short text.
  const inputCut = page.html.length > HTML_TO_MARKDOWN_MAX_INPUT_CHARS;
  if (full.length + (inputCut ? marker.length : 0) <= maxChars) {
    return inputCut ? full + marker : full;
  }
  return cut(full, maxChars - marker.length, header.length + 2) + marker;
}
