import { createHash } from "node:crypto";
import type { ConnectorItem } from "@sourceweft/contracts";
import { DevError } from "./errors";
import { MAX_METADATA_TERMS } from "./limits";

/**
 * The typed shape of a DEV API answer and the parsers that turn the untrusted
 * documents into it. A parser is strict about what identifies an article (its
 * id, url and dates) and throws a fixed-message `BAD_RESPONSE` for anything
 * that does not fit, never a partial object. Text a member could mistake for
 * structure (a title, a name, a tag) is collapsed to one line here. The article
 * `url` is kept as sent and becomes a link only through {@link articleUrl}.
 */

export type DevArticleListItem = {
  id: number;
  slug: string;
  title: string;
  /** As DEV sent it; untrusted until {@link articleUrl} accepts it. */
  url: string;
  canonicalUrl: string | null;
  /** As DEV sent it. */
  publishedAt: string;
  /** As DEV sent it; `null` when never edited. */
  editedAt: string | null;
  /** One line each, de-duplicated and sorted. */
  tags: string[];
  username: string;
  userName: string;
  /** The organization's display name, `null` for a personal article. */
  organization: string | null;
  readingTimeMinutes: number | null;
};

/** A single read: the list fields plus the HTML body (untrusted). */
export type DevArticle = DevArticleListItem & { bodyHtml: string };

/** Deliberately only these two fields: the user lookup also carries `email`. */
export type DevUser = { username: string; name: string };

export type DevOrg = { username: string; name: string };

// ------------------------------------------------------------------ text

const TITLE_MAX = 1_000;
const NAME_MAX = 1_000;
const TAG_MAX = 1_000;
/** The shape of an article slug; it ends up in metadata and in request paths. */
const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const FALLBACK_TITLE = "Untitled";
/** Raw text longer than this is cut before any processing: a name is short. */
const RAW_TEXT_MAX = 20_000;
/** Tags read from one article. */
const MAX_TAGS = 1_000;
/** Longest address accepted as a link. */
const URL_MAX = 2_048;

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

function bad(): DevError {
  return new DevError("BAD_RESPONSE");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** DEV ids are positive integers of at most ten digits. */
function isId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= 9_999_999_999
  );
}

const DATE_FORMAT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** A timestamp exactly as DEV sent it, which must be a real instant. */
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

function textOf(value: unknown, max: number): string {
  if (typeof value !== "string") throw bad();
  return lineOf(value, max);
}

/**
 * The tags of one article. A list item has `tag_list` as an array and `tags`
 * as a comma string; a single read swaps them. Pass both in either order: the
 * first that is an array of strings wins, else the first string is split on
 * `,`. Each tag is one line; empty ones are dropped; the result is de-duplicated
 * and sorted so both shapes give the same value (and the same hash).
 */
export function parseTags(raw: unknown, alt?: unknown): string[] {
  const candidates = [raw, alt];
  let entries: string[] | null = null;
  const array = candidates.find((value) => Array.isArray(value));
  if (array !== undefined) {
    const list = array as unknown[];
    if (list.length > MAX_TAGS) throw bad();
    if (!list.every((entry) => typeof entry === "string")) throw bad();
    entries = list as string[];
  } else {
    const text = candidates.find((value) => typeof value === "string") as
      string | undefined;
    if (text === undefined) throw bad();
    // Cut before splitting so a hostile string cannot make a huge array.
    entries = capText(text, RAW_TEXT_MAX).split(",");
    if (entries.length > MAX_TAGS) throw bad();
  }
  const tags = new Set<string>();
  for (const entry of entries) {
    const tag = lineOf(entry, TAG_MAX);
    if (tag !== "") tags.add(tag);
  }
  return [...tags].sort();
}

function optionalUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw bad();
  return value;
}

function optionalReadingTime(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw bad();
  }
  return value;
}

function parseOrganizationName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw bad();
  const name = textOf(value.name, NAME_MAX);
  if (name !== "") return name;
  return textOf(value.username, NAME_MAX) || null;
}

/** One entry of an article listing (no body). */
export function parseArticleListItem(raw: unknown): DevArticleListItem {
  if (!isRecord(raw) || !isId(raw.id)) throw bad();
  if (typeof raw.url !== "string" || raw.url === "") throw bad();
  if (typeof raw.slug !== "string" || !SLUG.test(raw.slug)) throw bad();
  const user = raw.user;
  if (!isRecord(user)) throw bad();
  const editedAt =
    raw.edited_at === undefined || raw.edited_at === null
      ? null
      : dateText(raw.edited_at);
  return {
    id: raw.id,
    slug: raw.slug,
    title: textOf(raw.title, TITLE_MAX),
    url: raw.url,
    canonicalUrl: optionalUrl(raw.canonical_url),
    publishedAt: dateText(raw.published_at),
    editedAt,
    tags: parseTags(raw.tag_list, raw.tags),
    username: textOf(user.username, NAME_MAX),
    userName: textOf(user.name, NAME_MAX),
    organization: parseOrganizationName(raw.organization),
    readingTimeMinutes: optionalReadingTime(raw.reading_time_minutes),
  };
}

/**
 * One article read singly. Only `body_html` is used for the body: the API's
 * `body_markdown` (which carries Liquid tags such as `{% embed %}`) is never
 * read.
 */
export function parseArticle(raw: unknown): DevArticle {
  const item = parseArticleListItem(raw);
  const record = raw as Record<string, unknown>;
  if (typeof record.body_html !== "string") throw bad();
  return { ...item, bodyHtml: record.body_html };
}

/** The answer of a list route: a JSON array; an `{ error }` object is not. */
export function parseArticleList(body: unknown): DevArticleListItem[] {
  if (!Array.isArray(body)) throw bad();
  return body.map((entry) => parseArticleListItem(entry));
}

/**
 * `username` and `name` only. The user lookup also returns the account's
 * `email`: it is never read, so it cannot be stored, logged or returned.
 */
export function parseUser(raw: unknown): DevUser {
  if (!isRecord(raw)) throw bad();
  return {
    username: textOf(raw.username, NAME_MAX),
    name: textOf(raw.name, NAME_MAX),
  };
}

export function parseOrg(raw: unknown): DevOrg {
  if (!isRecord(raw)) throw bad();
  return {
    username: textOf(raw.username, NAME_MAX),
    name: textOf(raw.name, NAME_MAX),
  };
}

// ------------------------------------------------------------------ hash

/**
 * Hex sha256 over `id | edited_at | published_at | title | url | canonical_url
 * | sorted tags`, fields joined with U+0000 and tags with U+0001 (neither can
 * occur in a one-line value); a null is the empty string. A list item and a
 * single read of one article carry all of these, so they hash alike. Known
 * limit: DEV does not guarantee that `edited_at` moves on every body edit.
 */
export function contentHashOf(item: DevArticleListItem | DevArticle): string {
  return createHash("sha256")
    .update(
      [
        String(item.id),
        item.editedAt ?? "",
        item.publishedAt,
        item.title,
        item.url,
        item.canonicalUrl ?? "",
        [...item.tags].sort().join("\u0001"),
      ].join("\u0000"),
    )
    .digest("hex");
}

// ------------------------------------------------------------ item build

const ARTICLE_URL_PREFIX = "https://dev.to/";

/**
 * The article's address, valid only as `https://dev.to/…` (host exactly
 * `dev.to`, no port, no userinfo, plain ASCII, no backslash or whitespace, at
 * most 2,048 characters). The citation URL comes only from here, never from a
 * request URL. Anything else is `LINK_INVALID`.
 */
export function articleUrl(raw: string): string {
  if (
    typeof raw !== "string" ||
    raw.length > URL_MAX ||
    !raw.startsWith(ARTICLE_URL_PREFIX) ||
    /[^\x21-\x7e]|\\/.test(raw)
  ) {
    throw new DevError("LINK_INVALID");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DevError("LINK_INVALID");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "dev.to" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new DevError("LINK_INVALID");
  }
  return parsed.href;
}

/**
 * An address safe to show as a link target: `https`, no userinfo, plain ASCII
 * without whitespace or backslash, at most 2,048 characters. Any host is
 * allowed (a canonical URL points at the original publication). `null` when
 * it does not qualify.
 */
export function httpsUrlOrNull(raw: string | null): string | null {
  if (raw === null || raw.length > URL_MAX || /[^\x21-\x7e]|\\/.test(raw)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }
  return parsed.href;
}

/** The display title: never empty. */
export function titleOf(item: { title: string }): string {
  return item.title === "" ? FALLBACK_TITLE : item.title;
}

/** An instant a parser already accepted, as ISO-8601 UTC. */
export function isoOf(value: string): string {
  return new Date(value).toISOString();
}

/** The scan's description of one article. */
export function toConnectorItem(
  item: DevArticleListItem | DevArticle,
): ConnectorItem {
  const url = articleUrl(item.url);
  const updated = item.editedAt ?? item.publishedAt;
  return {
    externalId: `dev:article:${item.id}`,
    externalUri: url,
    title: titleOf(item),
    mimeType: "text/markdown",
    sizeBytes: null,
    externalUpdatedAt: new Date(updated),
    contentHash: contentHashOf(item),
    metadata: {
      devId: item.id,
      slug: item.slug,
      username: item.username,
      organization: item.organization,
      tags: item.tags.slice(0, MAX_METADATA_TERMS),
      publishedAt: isoOf(item.publishedAt),
      editedAt: item.editedAt === null ? null : isoOf(item.editedAt),
      canonicalUrl: httpsUrlOrNull(item.canonicalUrl),
      readingTimeMinutes: item.readingTimeMinutes,
    },
  };
}
