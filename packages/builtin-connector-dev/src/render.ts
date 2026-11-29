import {
  HTML_TO_MARKDOWN_MAX_INPUT_CHARS,
  htmlToMarkdown,
} from "@sourceweft/html-text";
import { MAX_METADATA_TERMS, MAX_TEXT_CHARS } from "./limits";
import {
  articleUrl,
  capText,
  httpsUrlOrNull,
  isoOf,
  oneLine,
  titleOf,
  type DevArticle,
} from "./model";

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

/**
 * Renders one article as Markdown for indexing: its title, a metadata list
 * (author, organization when present, tags, published, edited when set, URL,
 * canonical URL when it differs and is an https address) and the body
 * converted from `body_html`. Titles, names, tags and dates are single lines
 * and the link and bracket syntax in them is escaped, so a hostile value cannot
 * create a section or a link. The URL comes from {@link articleUrl}
 * (`LINK_INVALID` otherwise). `body_markdown` is never used. The result,
 * including the final `[Content truncated]` line, fits in `maxChars`.
 */
export function renderContent(
  article: DevArticle,
  maxChars: number = MAX_TEXT_CHARS,
): string {
  if (!(maxChars >= MIN_MAX_CHARS)) {
    throw new RangeError(`maxChars must be at least ${MIN_MAX_CHARS}`);
  }
  const url = articleUrl(article.url);
  const username = inline(article.username, FIELD_MAX);
  const name = inline(article.userName, FIELD_MAX);
  let author: string;
  if (name !== null && username !== null) author = `${name} (@${username})`;
  else author = name ?? (username === null ? "Unknown" : `@${username}`);
  const rows = [`- Author: ${author}`];
  if (article.organization !== null) {
    const organization = inline(article.organization, FIELD_MAX);
    if (organization !== null) rows.push(`- Organization: ${organization}`);
  }
  const tags = article.tags
    .slice(0, MAX_METADATA_TERMS)
    .map((tag) => inline(tag, FIELD_MAX))
    .filter((tag): tag is string => tag !== null);
  if (tags.length > 0) {
    rows.push(`- Tags: ${capText(tags.join(", "), TERM_LIST_MAX)}`);
  }
  rows.push(`- Published: ${isoOf(article.publishedAt)}`);
  if (article.editedAt !== null) {
    rows.push(`- Edited: ${isoOf(article.editedAt)}`);
  }
  // Escaped like every other row: a valid dev.to address may still contain
  // brackets and parentheses that would otherwise form a link.
  rows.push(`- URL: ${inline(url, FIELD_MAX) ?? url}`);
  const canonical = httpsUrlOrNull(article.canonicalUrl);
  if (canonical !== null && canonical !== url) {
    const escaped = inline(canonical, FIELD_MAX);
    if (escaped !== null) rows.push(`- Canonical URL: ${escaped}`);
  }
  const header = [
    `# ${inline(titleOf(article), FIELD_MAX) ?? "Untitled"}`,
    "",
    ...rows,
  ].join("\n");
  // The body is converted without a cap so a cut is known to have happened;
  // the converter's own input ceiling bounds the work.
  const body = htmlToMarkdown(article.bodyHtml, {
    maxChars: Number.POSITIVE_INFINITY,
  });
  const full = body === "" ? header : `${header}\n\n${body}`;
  const marker = `\n\n${TRUNCATION_MARKER}`;
  // The converter ignores HTML past its input ceiling without saying so: that
  // is a truncation too, even when what it did read converts to a short text.
  const inputCut = article.bodyHtml.length > HTML_TO_MARKDOWN_MAX_INPUT_CHARS;
  if (full.length + (inputCut ? marker.length : 0) <= maxChars) {
    return inputCut ? full + marker : full;
  }
  return cut(full, maxChars - marker.length, header.length + 2) + marker;
}
