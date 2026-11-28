/**
 * An in-process fake of the BookStack REST API, exposed as a `fetch`. There
 * are no sockets: the fake is a function over `(url, init)` that records every
 * request and answers from a {@link FakeBookstackState}. It follows the
 * BookStack API documentation (demo.bookstackapp.com/api/docs); behaviour the
 * documentation does not state is marked below and has not been checked
 * against a live instance:
 *
 * - routes live under `<siteBase>/api/<route>` with no trailing slash. A
 *   trailing slash answers 301 to the slash-less form, query included (a
 *   client that followed it would carry its header along);
 * - the token is accepted only as `Authorization: Token <id>:<secret>`. A
 *   missing, malformed or wrong one is 401 with the JSON body
 *   `{ "error": { "code": 401, "message": "..." } }` (the message wording is
 *   not documented); a correct token whose user lacks "Access System API" is
 *   403 with the same body shape. A token in the query string is ignored;
 * - lists (`books`, `chapters`, `pages`) answer `{ data: [...], total }`.
 *   `count` defaults to 100 and is clamped to 1..500, `offset` defaults to 0,
 *   `sort` is `+field` or `-field` (ASSUMPTION: an invalid sort field answers
 *   400 here; real BookStack may ignore an unknown sort instead), and
 *   `filter[field]=value` and `filter[field:op]=value` (`eq ne gt lt gte lte
 *   like`) narrow the rows. A
 *   `like` value uses `%` and `_` as wildcards and `\` as the escape, matched
 *   case-insensitively as in MySQL. A filter on a field the rows do not have
 *   is ignored;
 * - page list items carry `id, book_id, chapter_id, name, slug, priority,
 *   draft, revision_count, template, created_at, updated_at, created_by,
 *   updated_by, owned_by, editor, book_slug` (`chapter_id` is 0 for a page
 *   directly in a book), with no body and no `url`. Chapter items carry
 *   `book_slug` too, book items do not;
 * - `GET pages/<id>` adds `html`, `raw_html`, `markdown`, `tags` and
 *   `comments` and has neither `url` nor `book_slug`. A missing item is 404
 *   with the JSON error body. ASSUMPTION (not documented): an item the token's
 *   user cannot view, and everything inside a hidden book or chapter (the
 *   `visible: false` modelling), is 404 on a read and absent from lists;
 * - whether lists include drafts is not documented: `listDrafts` (default
 *   true) lets a test serve them, so the connector must filter them itself.
 *
 * Faults (status overrides, network errors, hangs, redirects), header
 * mutations, a `beforeRequest` hook and direct state mutation are available to
 * a test, in the style of `fake-ghost.ts`.
 */

export type FakeTag = { name: string; value?: string };

export type FakeBook = {
  id: number;
  name?: string;
  slug?: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
  /** `false` hides the book (and everything in it) from the token's user. */
  visible?: boolean;
  /** Merged over the served object last, so a test can serve hostile values. */
  raw?: Record<string, unknown>;
};

export type FakeChapter = {
  id: number;
  book_id: number;
  name?: string;
  slug?: string;
  description?: string;
  priority?: number;
  created_at?: string;
  updated_at?: string;
  visible?: boolean;
  raw?: Record<string, unknown>;
};

export type FakePage = {
  id: number;
  book_id: number;
  /** A page directly in a book has no chapter (served as 0). */
  chapter_id?: number | null;
  name?: string;
  slug?: string;
  draft?: boolean;
  /** The rendered body served by `GET pages/<id>`. */
  html?: string;
  /** Served as `markdown` (the connector never uses it). */
  markdown?: string;
  tags?: FakeTag[];
  priority?: number;
  created_at?: string;
  updated_at?: string;
  visible?: boolean;
  raw?: Record<string, unknown>;
};

export type FakeBookstackState = {
  books: FakeBook[];
  chapters: FakeChapter[];
  pages: FakePage[];
  /** `false`: a valid token whose user lacks "Access System API" gets 403. */
  apiAccess: boolean;
  /** Whether list answers include draft pages. */
  listDrafts: boolean;
};

/** What the whole site answers instead of BookStack. */
export type NotBookstackMode = "html" | "not-found";

export type FakeBookstackOptions = {
  /** The validated site base, e.g. `https://docs.example` or `.../wiki`. */
  siteBase: string;
  /** The accepted token id; default {@link DEFAULT_TOKEN_ID}. */
  tokenId?: string;
  /** The accepted token secret; default {@link DEFAULT_TOKEN_SECRET}. */
  tokenSecret?: string;
  books?: FakeBook[];
  chapters?: FakeChapter[];
  pages?: FakePage[];
  apiAccess?: boolean;
  listDrafts?: boolean;
  /** The site is not BookStack: every request is answered with HTML or a 404. */
  notBookstack?: NotBookstackMode;
  /** Runs before each request is served; may mutate the state. */
  beforeRequest?: (request: RecordedRequest, fake: FakeBookstack) => void;
};

export type RecordedRequest = {
  method: string;
  /** Full URL as requested. */
  url: string;
  /** Lower-cased host. */
  host: string;
  /** Path without the query. */
  path: string;
  /** The raw query string, without the `?` (to assert how names are encoded). */
  search: string;
  /** Decoded query parameters (last value of a repeated name wins). */
  query: Record<string, string>;
  /** Every decoded value of every query parameter. */
  queryAll: Record<string, string[]>;
  /** Lower-cased request header names to values. */
  headers: Record<string, string>;
  /** The RequestInit keys the caller passed. */
  initKeys: string[];
  /** The `redirect` mode the caller asked for, if any. */
  redirect: string | undefined;
};

export type FakeFault =
  | { status: number; headers?: Record<string, string>; body?: string }
  | { networkError: true }
  /** Never answer; rejects with an AbortError when the request's signal aborts. */
  | { hang: true };

export type FakeBookstack = {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  /** The live state; mutate it directly or through {@link setState}. */
  state: FakeBookstackState;
  setState(state: Partial<FakeBookstackState>): void;
  /** The next `times` requests (optionally only those matching) get `fault`. */
  failNext(
    fault: FakeFault,
    times?: number,
    match?: (request: RecordedRequest) => boolean,
  ): void;
  /** The next `times` requests answer 429 with a `Retry-After` of `seconds`. */
  rateLimitNext(seconds: number | string, times?: number): void;
  /** The next `times` requests answer 429 without a `Retry-After`. */
  rateLimitNextWithoutRetryAfter(times?: number): void;
  /** The next `times` requests answer a redirect to `location`. */
  redirectNext(location: string, times?: number, status?: number): void;
  /** Set (string) or remove (null) response headers on the next `times` served responses. */
  mutateNext(headers: Record<string, string | null>, times?: number): void;
  /** Replaces the `beforeRequest` hook (or removes it with `undefined`). */
  onBeforeRequest(hook: FakeBookstackOptions["beforeRequest"]): void;
};

/** The shape of a real token: 32 alphanumeric characters each. */
export const DEFAULT_TOKEN_ID = "kWq3Zb7XcM9aTn2Vd5LpRs8YfGh4JuE1";
export const DEFAULT_TOKEN_SECRET = "Hn6BvC0xQe3PzA7sKm9DtLw2UjR5YgFi";

const DATE = "2026-01-01T00:00:00.000000Z";
const MAX_COUNT = 500;
const DEFAULT_COUNT = 100;

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function errorBody(status: number, message: string): Response {
  return json({ error: { code: status, message } }, status);
}

function basePathOf(siteBase: string): string {
  const path = new URL(siteBase).pathname;
  return path === "/" ? "" : path.replace(/\/$/, "");
}

type Op = "eq" | "ne" | "gt" | "lt" | "gte" | "lte" | "like";
const OPS = new Set<string>(["eq", "ne", "gt", "lt", "gte", "lte", "like"]);

type Filter = { field: string; op: Op; value: string };

/** `filter[field]` and `filter[field:op]` parameters; others are not filters. */
function filtersOf(query: Record<string, string>): Filter[] {
  const out: Filter[] = [];
  for (const [name, value] of Object.entries(query)) {
    const m = /^filter\[([a-z_]+)(?::([a-z]+))?\]$/.exec(name);
    if (m === null) continue;
    const op = m[2] ?? "eq";
    if (!OPS.has(op)) continue;
    out.push({ field: m[1] as string, op: op as Op, value });
  }
  return out;
}

/** A SQL `LIKE` pattern as a case-insensitive regular expression. */
function likeToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] as string;
    if (ch === "\\" && i + 1 < pattern.length) {
      i += 1;
      source += (pattern[i] as string).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "%") source += "[\\s\\S]*";
    else if (ch === "_") source += "[\\s\\S]";
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "i");
}

function matches(row: Record<string, unknown>, filter: Filter): boolean {
  if (!(filter.field in row)) return true;
  const cell = row[filter.field];
  const left = cell === null || cell === undefined ? "" : String(cell);
  const right = filter.value;
  const numeric =
    typeof cell === "number" && right.trim() !== "" && !Number.isNaN(+right);
  const cmp = numeric
    ? Math.sign((cell as number) - Number(right))
    : left < right
      ? -1
      : left > right
        ? 1
        : 0;
  switch (filter.op) {
    case "eq":
      return cmp === 0;
    case "ne":
      return cmp !== 0;
    case "gt":
      return cmp > 0;
    case "lt":
      return cmp < 0;
    case "gte":
      return cmp >= 0;
    case "lte":
      return cmp <= 0;
    case "like":
      return likeToRegExp(right).test(left);
  }
}

function sortRows(
  rows: Record<string, unknown>[],
  sort: string | undefined,
): Record<string, unknown>[] | null {
  // A literal `+` in a query string decodes to a space: accept that as `+`.
  const spec = (sort ?? "+id").replace(/^ /, "+");
  const m = /^([+-])([a-z_]+)$/.exec(spec);
  if (m === null) return null;
  const dir = m[1] === "-" ? -1 : 1;
  const field = m[2] as string;
  return [...rows].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    if (av !== bv) {
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * dir;
      }
      return String(av ?? "") < String(bv ?? "") ? -dir : dir;
    }
    return (a.id as number) - (b.id as number);
  });
}

export function createFakeBookstack(
  options: FakeBookstackOptions,
): FakeBookstack {
  const siteBase = options.siteBase.replace(/\/$/, "");
  const siteHost = new URL(siteBase).host.toLowerCase();
  const basePath = basePathOf(siteBase);
  const apiPrefix = `${basePath}/api`;
  const tokenId = options.tokenId ?? DEFAULT_TOKEN_ID;
  const tokenSecret = options.tokenSecret ?? DEFAULT_TOKEN_SECRET;

  const state: FakeBookstackState = {
    books: options.books ?? [],
    chapters: options.chapters ?? [],
    pages: options.pages ?? [],
    apiAccess: options.apiAccess ?? true,
    listDrafts: options.listDrafts ?? true,
  };

  const requests: RecordedRequest[] = [];
  const faults: {
    fault: FakeFault;
    left: number;
    match?: (request: RecordedRequest) => boolean;
  }[] = [];
  const mutations: { headers: Record<string, string | null>; left: number }[] =
    [];
  let hook = options.beforeRequest;

  const bookById = (id: number) => state.books.find((b) => b.id === id);
  const chapterById = (id: number) => state.chapters.find((c) => c.id === id);
  const bookSlug = (b: FakeBook) => b.slug ?? `book-${b.id}`;

  /** A book is visible when it is, and the chapter too if the page has one. */
  const bookVisible = (id: number) => bookById(id)?.visible !== false;

  function bookObject(b: FakeBook): Record<string, unknown> {
    return {
      id: b.id,
      name: b.name ?? `Book ${b.id}`,
      slug: bookSlug(b),
      description: b.description ?? "",
      created_at: b.created_at ?? DATE,
      updated_at: b.updated_at ?? DATE,
      created_by: 1,
      updated_by: 1,
      owned_by: 1,
      ...b.raw,
    };
  }

  function chapterObject(c: FakeChapter): Record<string, unknown> {
    const book = bookById(c.book_id);
    return {
      id: c.id,
      book_id: c.book_id,
      name: c.name ?? `Chapter ${c.id}`,
      slug: c.slug ?? `chapter-${c.id}`,
      description: c.description ?? "",
      priority: c.priority ?? 1,
      created_at: c.created_at ?? DATE,
      updated_at: c.updated_at ?? DATE,
      created_by: 1,
      updated_by: 1,
      owned_by: 1,
      book_slug: book ? bookSlug(book) : `book-${c.book_id}`,
      ...c.raw,
    };
  }

  function pageListObject(p: FakePage): Record<string, unknown> {
    const book = bookById(p.book_id);
    return {
      id: p.id,
      book_id: p.book_id,
      chapter_id: p.chapter_id ?? 0,
      name: p.name ?? `Page ${p.id}`,
      slug: p.slug ?? `page-${p.id}`,
      priority: p.priority ?? 1,
      draft: p.draft ?? false,
      revision_count: 1,
      template: false,
      created_at: p.created_at ?? DATE,
      updated_at: p.updated_at ?? DATE,
      created_by: 1,
      updated_by: 1,
      owned_by: 1,
      editor: "wysiwyg",
      book_slug: book ? bookSlug(book) : `book-${p.book_id}`,
      ...p.raw,
    };
  }

  function pageItemObject(p: FakePage): Record<string, unknown> {
    const html = p.html ?? `<p>Body ${p.id}</p>`;
    return {
      id: p.id,
      book_id: p.book_id,
      chapter_id: p.chapter_id ?? 0,
      name: p.name ?? `Page ${p.id}`,
      slug: p.slug ?? `page-${p.id}`,
      html,
      raw_html: html,
      markdown: p.markdown ?? "",
      priority: p.priority ?? 1,
      draft: p.draft ?? false,
      revision_count: 1,
      template: false,
      created_at: p.created_at ?? DATE,
      updated_at: p.updated_at ?? DATE,
      created_by: { id: 1, name: "Admin", slug: "admin" },
      updated_by: { id: 1, name: "Admin", slug: "admin" },
      owned_by: { id: 1, name: "Admin", slug: "admin" },
      editor: "wysiwyg",
      tags: (p.tags ?? []).map((t, order) => ({
        name: t.name,
        value: t.value ?? "",
        order,
      })),
      comments: { active_threads: [], archived_threads: [] },
      ...p.raw,
    };
  }

  function pageVisible(p: FakePage): boolean {
    if (p.visible === false || !bookVisible(p.book_id)) return false;
    const chapterId = p.chapter_id ?? 0;
    if (chapterId !== 0) {
      const chapter = chapterById(chapterId);
      if (chapter !== undefined && chapter.visible === false) return false;
    }
    return true;
  }

  function chapterVisible(c: FakeChapter): boolean {
    return c.visible !== false && bookVisible(c.book_id);
  }

  function serveList(
    request: RecordedRequest,
    rows: Record<string, unknown>[],
  ): Response {
    let selected = rows;
    for (const filter of filtersOf(request.query)) {
      selected = selected.filter((row) => matches(row, filter));
    }
    const ordered = sortRows(selected, request.query.sort);
    if (ordered === null) {
      return errorBody(400, "Invalid sort parameter");
    }
    const askedCount = Number(request.query.count ?? DEFAULT_COUNT);
    const count = Number.isFinite(askedCount)
      ? Math.min(MAX_COUNT, Math.max(1, Math.trunc(askedCount)))
      : DEFAULT_COUNT;
    const askedOffset = Number(request.query.offset ?? 0);
    const offset = Number.isFinite(askedOffset)
      ? Math.max(0, Math.trunc(askedOffset))
      : 0;
    return json({
      data: ordered.slice(offset, offset + count),
      total: ordered.length,
    });
  }

  function notFound(): Response {
    return errorBody(404, "No matching resource found for the given request.");
  }

  function serve(request: RecordedRequest): Response {
    if (options.notBookstack === "html") {
      return new Response("<!doctype html><html><body>Hello</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (options.notBookstack === "not-found") {
      return new Response("<html><body>Not found</body></html>", {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (request.host !== siteHost) {
      return new Response("not found", { status: 404 });
    }
    if (request.method !== "GET") {
      return errorBody(405, "Method not allowed");
    }
    const path = request.path;
    if (path !== apiPrefix && !path.startsWith(`${apiPrefix}/`)) {
      return new Response("<html><body>Not found</body></html>", {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    // A trailing slash redirects to the slash-less form, query included. The
    // token check comes after, as in the router.
    if (path.endsWith("/")) {
      const search = request.search === "" ? "" : `?${request.search}`;
      return new Response(null, {
        status: 301,
        headers: {
          location: `${siteBase}${path.slice(basePath.length, -1)}${search}`,
        },
      });
    }

    const authorization = request.headers.authorization;
    if (authorization === undefined || authorization === "") {
      return errorBody(401, "No authorization token found on the request");
    }
    if (authorization !== `Token ${tokenId}:${tokenSecret}`) {
      return errorBody(401, "Incorrect token provided");
    }
    if (!state.apiAccess) {
      return errorBody(
        403,
        "The owner of the used API token does not have permission to make API calls",
      );
    }

    const route = path.slice(apiPrefix.length + 1);
    switch (route) {
      case "books":
        return serveList(
          request,
          state.books.filter((b) => b.visible !== false).map(bookObject),
        );
      case "chapters":
        return serveList(
          request,
          state.chapters.filter(chapterVisible).map(chapterObject),
        );
      case "pages":
        return serveList(
          request,
          state.pages
            .filter((p) => pageVisible(p) && (state.listDrafts || !p.draft))
            .map(pageListObject),
        );
    }
    const single = /^(books|chapters|pages)\/([0-9]+)$/.exec(route);
    if (single) {
      const id = Number(single[2]);
      switch (single[1]) {
        case "books": {
          const book = bookById(id);
          return book && book.visible !== false
            ? json(bookObject(book))
            : notFound();
        }
        case "chapters": {
          const chapter = chapterById(id);
          return chapter && chapterVisible(chapter)
            ? json(chapterObject(chapter))
            : notFound();
        }
        default: {
          const page = state.pages.find((p) => p.id === id);
          return page && pageVisible(page)
            ? json(pageItemObject(page))
            : notFound();
        }
      }
    }
    return notFound();
  }

  const fake: FakeBookstack = {
    fetch: (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = new URL(String(input));
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      const query: Record<string, string> = {};
      const queryAll: Record<string, string[]> = {};
      url.searchParams.forEach((value, name) => {
        query[name] = value;
        (queryAll[name] ??= []).push(value);
      });
      const request: RecordedRequest = {
        method: init?.method ?? "GET",
        url: url.toString(),
        host: url.host.toLowerCase(),
        path: url.pathname,
        search: url.search.replace(/^\?/, ""),
        query,
        queryAll,
        headers,
        initKeys: init ? Object.keys(init) : [],
        redirect: init?.redirect,
      };
      requests.push(request);

      hook?.(request, fake);

      const index = faults.findIndex((f) => !f.match || f.match(request));
      const pending = index === -1 ? undefined : faults[index];
      if (pending) {
        pending.left -= 1;
        if (pending.left <= 0) faults.splice(index, 1);
        const { fault } = pending;
        if ("networkError" in fault) throw new TypeError("fetch failed");
        if ("hang" in fault) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("aborted", "AbortError")),
              { once: true },
            );
          });
        }
        const bodyless = [101, 204, 205, 304].includes(fault.status);
        return new Response(bodyless ? null : (fault.body ?? ""), {
          status: fault.status,
          headers: fault.headers,
        });
      }

      const response = serve(request);
      const mutation = mutations[0];
      if (!mutation) return response;
      mutation.left -= 1;
      if (mutation.left <= 0) mutations.shift();
      const merged = new Headers(response.headers);
      for (const [name, value] of Object.entries(mutation.headers)) {
        if (value === null) merged.delete(name);
        else merged.set(name, value);
      }
      return new Response(response.body, {
        status: response.status,
        headers: merged,
      });
    }) as typeof fetch,
    requests,
    state,
    setState(next) {
      Object.assign(state, next);
    },
    failNext(fault, times = 1, match) {
      faults.push({ fault, left: times, match });
    },
    rateLimitNext(seconds, times = 1) {
      faults.push({
        fault: {
          status: 429,
          headers: { "retry-after": String(seconds) },
          body: "",
        },
        left: times,
      });
    },
    rateLimitNextWithoutRetryAfter(times = 1) {
      faults.push({
        fault: {
          status: 429,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            error: { code: 429, message: "Too Many Attempts." },
          }),
        },
        left: times,
      });
    },
    redirectNext(location, times = 1, status = 302) {
      faults.push({
        fault: { status, headers: { location } },
        left: times,
      });
    },
    mutateNext(headers, times = 1) {
      mutations.push({ headers, left: times });
    },
    onBeforeRequest(next) {
      hook = next;
    },
  };
  return fake;
}

/**
 * Two books, one chapter, four pages: `Intro` and `Setup` in the chapter,
 * `Overview` directly in the first book, `Elsewhere` in the second book; and
 * one draft page in the first book.
 */
export function sampleState(): {
  books: FakeBook[];
  chapters: FakeChapter[];
  pages: FakePage[];
} {
  const books: FakeBook[] = [
    { id: 1, name: "Handbook", slug: "handbook" },
    { id: 2, name: "Runbook", slug: "runbook" },
  ];
  const chapters: FakeChapter[] = [
    { id: 10, book_id: 1, name: "Basics", slug: "basics" },
  ];
  const pages: FakePage[] = [
    {
      id: 100,
      book_id: 1,
      chapter_id: 10,
      name: "Intro",
      slug: "intro",
      tags: [{ name: "audience", value: "everyone" }],
    },
    { id: 101, book_id: 1, chapter_id: 10, name: "Setup", slug: "setup" },
    { id: 102, book_id: 1, name: "Overview", slug: "overview" },
    { id: 103, book_id: 2, name: "Elsewhere", slug: "elsewhere" },
    {
      id: 104,
      book_id: 1,
      name: "Unfinished",
      slug: "unfinished",
      draft: true,
    },
  ];
  return { books, chapters, pages };
}
