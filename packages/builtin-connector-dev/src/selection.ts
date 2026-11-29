import type {
  ConnectorSelectionBrowseResult,
  ConnectorSelectionDescribeItem,
  ConnectorSelectionDescribeResult,
  ConnectorSelectionEntry,
  ConnectorSelectionSearchResult,
} from "@sourceweft/contracts";
import type { DevClient } from "./client";
import { DEV_CONTAINER_ID_PATTERN, DEV_ID_PATTERN } from "./contribution";
import { DevError } from "./errors";
import { ACTION_DEADLINE_MS, MAX_BROWSE_ENTRIES, PER_PAGE } from "./limits";
import {
  isoOf,
  titleOf,
  type DevArticleListItem,
  type DevOrg,
  type DevUser,
} from "./model";

/** The contract's bounds on an entry name and detail. */
const NAME_MAX = 1024;
const DETAIL_MAX = 2048;
/** The cursor bound (matches the contribution's `maxLength`). */
const CURSOR_MAX = 4096;
/** The describe `ids` bound (matches the contribution's `maxItems`). */
const DESCRIBE_MAX_IDS = 100;
/** A pasted article address is cut off here; no valid one is longer. */
const URL_QUERY_MAX = 2_048;
/** Past this a cursor can never be valid: DEV stops paging at an offset of
 * 30,000, which is page 31 at {@link PER_PAGE} per page, so page 30 is the
 * last one that can be read. */
const MAX_PAGE = 30_000 / PER_PAGE;

const CONTAINER_ID = new RegExp(DEV_CONTAINER_ID_PATTERN);
const DESCRIBE_ID = new RegExp(DEV_ID_PATTERN);
/** A user or organization name as typed, with an optional leading `@`. */
const NAME_QUERY = /^@?([A-Za-z0-9_]{1,30})$/;
const URL_USER = /^[A-Za-z0-9_]{1,30}$/;
const URL_SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const ARTICLE_URL_PREFIX = "https://dev.to/";

/** What every selection action receives: a client and the request as the
 * platform validated it. The deadline is the action's wall-clock ceiling; the
 * adapter also aborts the client's signal when it passes, so a request in
 * flight is cancelled. `now` and `deadlineMs` exist for tests. */
export type SelectionContext = {
  client: DevClient;
  flavor: "public" | "account";
  /** The stored account's username (account flavor only). */
  username?: string;
  request: Record<string, unknown>;
  now?: () => number;
  deadlineMs?: number;
};

const configInvalid = (): DevError => new DevError("CONFIG_INVALID");

const truncate = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Starts the action's clock and returns the check each request must pass: once
 * the deadline has passed the action ends with the same error an unreachable
 * site gives (the client reports its own aborted requests that way). An action
 * therefore never returns a partial result: it finishes in time or throws.
 */
function startClock(context: SelectionContext): () => void {
  const now = context.now ?? Date.now;
  const deadline = now() + (context.deadlineMs ?? ACTION_DEADLINE_MS);
  return () => {
    if (now() >= deadline) throw new DevError("SITE_UNREACHABLE");
  };
}

// ---------------------------------------------------------------- cursors

/** A cursor is the next page of DEV's list (`p`, from 1) and how many of that
 * page's rows were already returned (`o`): one call returns at most
 * {@link MAX_BROWSE_ENTRIES} rows while DEV serves {@link PER_PAGE} a page. */
type Position = { p: number; o: number };

function encodeCursor(position: Position): string {
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

/** Strict inverse of {@link encodeCursor}; an absent or empty cursor is the
 * start. Anything else that is not exactly a valid position is
 * `CONFIG_INVALID`. */
function decodeCursor(cursor: unknown): Position {
  if (cursor === undefined || cursor === "") return { p: 1, o: 0 };
  if (typeof cursor !== "string" || cursor.length > CURSOR_MAX) {
    throw configInvalid();
  }
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.toString("base64url") !== cursor) throw configInvalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw configInvalid();
  }
  if (!isRecord(parsed) || Object.keys(parsed).length !== 2) {
    throw configInvalid();
  }
  const { p, o } = parsed;
  if (
    typeof p !== "number" ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > MAX_PAGE ||
    typeof o !== "number" ||
    !Number.isSafeInteger(o) ||
    o < 0 ||
    o >= PER_PAGE
  ) {
    throw configInvalid();
  }
  return { p, o };
}

// ---------------------------------------------------------------- entries

/** `@username`, or `null` when DEV sent none. Names are already one line. */
function handle(username: string): string | null {
  return username === "" ? null : truncate(`@${username}`, DETAIL_MAX);
}

function articleEntry(item: DevArticleListItem): ConnectorSelectionEntry {
  return {
    id: `article:${item.id}`,
    kind: "article",
    name: truncate(titleOf(item), NAME_MAX),
    detail: handle(item.username),
    selectable: true,
    // An article is a leaf.
    expandable: false,
    disabledReason: null,
    size: null,
    modifiedAt: isoOf(item.editedAt ?? item.publishedAt),
  };
}

/** A user or organization: a container that opens to its articles. `name` is
 * the lower-cased name that was asked for (ids are lower-case), `found` what
 * DEV answered. */
function accountEntry(
  kind: "user" | "org",
  name: string,
  found: DevUser | DevOrg,
): ConnectorSelectionEntry {
  return {
    id: `${kind}:${name}`,
    kind,
    name: truncate(found.name === "" ? name : found.name, NAME_MAX),
    detail: handle(found.username === "" ? name : found.username),
    selectable: true,
    expandable: true,
    disabledReason: null,
    size: null,
    modifiedAt: null,
  };
}

// ----------------------------------------------------------------- browse

type Container = NonNullable<ConnectorSelectionBrowseResult["container"]>;

function browseResult(
  container: Container | null,
  entries: ConnectorSelectionEntry[],
  next: Position | null,
): ConnectorSelectionBrowseResult {
  return {
    container,
    breadcrumbs: [],
    entries,
    cursor: next === null ? "" : encodeCursor(next),
    hasMore: next !== null,
    helpLink: null,
  };
}

/**
 * Reads the slice of a DEV list a cursor points at: the page it names, from
 * the row it names, at most {@link MAX_BROWSE_ENTRIES} rows. DEV has no total,
 * so a page that came back full may be followed by more (the next call then
 * finds it empty and ends); a short page is the end. A page is read again for
 * the next slice of it, so a call is always one request.
 */
async function listSlice(
  check: () => void,
  cursor: unknown,
  fetchPage: (page: number) => Promise<DevArticleListItem[]>,
): Promise<{ entries: ConnectorSelectionEntry[]; next: Position | null }> {
  const { p, o } = decodeCursor(cursor);
  check();
  const rows = await fetchPage(p);
  const slice = rows.slice(o, o + MAX_BROWSE_ENTRIES);
  const consumed = o + slice.length;
  let next: Position | null = null;
  if (consumed < rows.length) next = { p, o: consumed };
  else if (rows.length >= PER_PAGE && p < MAX_PAGE) next = { p: p + 1, o: 0 };
  return { entries: slice.map(articleEntry), next };
}

/**
 * `dev.browse` / `dev_account.browse`. The public root lists nothing (there is
 * no "all of dev.to" to browse; the member searches for an account instead). A
 * `user:` or `org:` container lists that account's published articles as
 * selectable leaves; an unknown account is `NOT_FOUND`. The account root lists
 * the member's own published articles and has no containers. One call returns
 * at most {@link MAX_BROWSE_ENTRIES} entries and continues through an opaque
 * cursor, so nothing is silently cut.
 */
export async function browseSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionBrowseResult> {
  const { client, flavor, request } = context;
  const check = startClock(context);
  const target = request.containerId;
  if (target !== undefined && target !== null) {
    if (typeof target !== "string" || !CONTAINER_ID.test(target)) {
      throw configInvalid();
    }
  }

  if (flavor === "account") {
    // The account is the scope: there is nothing to open.
    if (target !== undefined && target !== null) throw configInvalid();
    const { entries, next } = await listSlice(check, request.cursor, (page) =>
      client.listOwnArticles("published", page),
    );
    return browseResult(null, entries, next);
  }

  if (target === undefined || target === null) {
    // Nothing to list without a search, and nothing to continue.
    if (request.cursor !== undefined && request.cursor !== "") {
      throw configInvalid();
    }
    return browseResult(null, [], null);
  }

  const kind = target.slice(0, target.indexOf(":")) as "user" | "org";
  const name = target.slice(target.indexOf(":") + 1);
  // Decoded first so a bad cursor never costs a request.
  decodeCursor(request.cursor);
  check();
  const found =
    kind === "user" ? await client.getUser(name) : await client.getOrg(name);
  if (found === null) throw new DevError("NOT_FOUND");
  const { entries, next } = await listSlice(check, request.cursor, (page) =>
    kind === "user"
      ? client.listUserArticles(name, page)
      : client.listOrgArticles(name, page),
  );
  const { id, name: title, detail } = accountEntry(kind, name, found);
  return browseResult({ id, kind, name: title, detail }, entries, next);
}

// ----------------------------------------------------------------- search

const EMPTY_SEARCH: ConnectorSelectionSearchResult = {
  entries: [],
  cursor: "",
  hasMore: false,
};

/**
 * The username and slug of a strict dev.to article address, or `null`. The
 * address must be `https://dev.to/<user>/<slug>` with a plain printable-ASCII
 * form: the host is exactly `dev.to` (no port, no userinfo, no other
 * subdomain), the path exactly two segments of the allowed characters (a
 * trailing slash is fine, `.`/`..`/`%` and empty segments are not), and a
 * query string or fragment is ignored. The path is read from the text as typed,
 * never from a normalised URL, so a dot segment cannot redirect it.
 */
function parseArticleAddress(
  text: string,
): { username: string; slug: string } | null {
  if (
    text.length > URL_QUERY_MAX ||
    !text.toLowerCase().startsWith(ARTICLE_URL_PREFIX) ||
    /[^\x21-\x7e]|\\/.test(text)
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "dev.to" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }
  const rest = text.slice(ARTICLE_URL_PREFIX.length).split(/[?#]/, 1)[0] ?? "";
  const segments = rest.split("/");
  if (segments.length === 3 && segments[2] === "") segments.pop();
  const [username, slug] = segments;
  if (
    segments.length !== 2 ||
    username === undefined ||
    slug === undefined ||
    !URL_USER.test(username) ||
    !URL_SLUG.test(slug)
  ) {
    return null;
  }
  return { username, slug };
}

/**
 * `dev.search`: the trimmed query is either a dev.to article address, resolved
 * to the one article it names, or a user or organization name (an optional
 * leading `@`), looked up as a user and as an organization and returned as a
 * container for each that exists, so a name held under both kinds is two
 * entries. Anything else is an empty result, never an error. The lookups read
 * only `username` and `name`. A search is complete in itself and has no
 * cursor. In the account flavor only the member's own article, by address, can
 * be found: the account has no containers.
 */
export async function searchSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionSearchResult> {
  const { client, flavor, request } = context;
  const { query } = request;
  if (typeof query !== "string") throw configInvalid();
  // A search never continues, so it never has a cursor to come back to.
  if (request.cursor !== undefined && request.cursor !== "") {
    throw configInvalid();
  }
  const check = startClock(context);
  const text = query.trim();

  const address = parseArticleAddress(text);
  if (address !== null) {
    check();
    const article = await client.getArticleBySlug(
      address.username,
      address.slug,
    );
    if (article === null) return EMPTY_SEARCH;
    if (
      flavor === "account" &&
      article.username.toLowerCase() !== context.username?.toLowerCase()
    ) {
      return EMPTY_SEARCH;
    }
    return { entries: [articleEntry(article)], cursor: "", hasMore: false };
  }

  if (flavor === "account") return EMPTY_SEARCH;
  const match = NAME_QUERY.exec(text);
  if (match === null) return EMPTY_SEARCH;
  const name = (match[1] as string).toLowerCase();

  const entries: ConnectorSelectionEntry[] = [];
  check();
  const user = await client.getUser(name);
  if (user !== null) entries.push(accountEntry("user", name, user));
  check();
  const org = await client.getOrg(name);
  if (org !== null) entries.push(accountEntry("org", name, org));
  return { entries, cursor: "", hasMore: false };
}

// --------------------------------------------------------------- describe

type DescribeId = { id: string; kind: "user" | "org" | "article"; key: string };

function parseDescribeIds(
  request: Record<string, unknown>,
  flavor: "public" | "account",
): DescribeId[] {
  const raw = request.ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > DESCRIBE_MAX_IDS) {
    throw configInvalid();
  }
  const ids: DescribeId[] = [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (typeof id !== "string" || !DESCRIBE_ID.test(id)) throw configInvalid();
    const kind = id.slice(0, id.indexOf(":")) as DescribeId["kind"];
    // The account holds only its own articles.
    if (flavor === "account" && kind !== "article") throw configInvalid();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push({ id, kind, key: id.slice(id.indexOf(":") + 1) });
  }
  return ids;
}

/**
 * `dev.describe`: kind-qualified ids to display names, in request order, each
 * id once, at most 100. An article title is one single read, a user or an
 * organization one lookup each (all sequential, at the request gap, so 100 ids
 * fit well inside the action deadline). An id DEV does not know, or an
 * unpublished article, is omitted. Only the name is read from a lookup.
 */
export async function describeSelection(
  context: SelectionContext,
): Promise<ConnectorSelectionDescribeResult> {
  const { client, flavor, request } = context;
  const ids = parseDescribeIds(request, flavor);
  const check = startClock(context);

  const items: ConnectorSelectionDescribeItem[] = [];
  for (const { id, kind, key } of ids) {
    check();
    let name: string | null = null;
    if (kind === "article") {
      const article = await client.getArticle(Number(key));
      if (article !== null) name = titleOf(article);
    } else {
      const found =
        kind === "user" ? await client.getUser(key) : await client.getOrg(key);
      if (found !== null) name = found.name === "" ? key : found.name;
    }
    if (name === null) continue;
    items.push({
      id,
      kind,
      name: truncate(name, NAME_MAX),
      detail: null,
      exists: true,
      meta: {},
    });
  }
  return { items };
}
