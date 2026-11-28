import { BookstackError } from "./errors";
import {
  BOOKSTACK_USER_AGENT,
  PAGE_SIZE,
  MAX_REQUESTS,
  MAX_RESPONSE_BYTES,
  MAX_RETRIES,
  MAX_RETRY_DELAY_MS,
  MIN_REQUEST_GAP_MS,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAY_MS,
} from "./limits";
import {
  parseBook,
  parseChapter,
  parseListEnvelope,
  parsePage,
  parsePageListItem,
  type BookstackBook,
  type BookstackChapter,
  type BookstackPage,
  type BookstackPageListItem,
} from "./model";
import { parseSiteUrl } from "./site-url";

/** Limits a test may lower; production uses the constants in `limits.ts`. */
export type ClientLimits = {
  maxRequests: number;
  maxRetries: number;
  /** Wait before retrying a 429 that carries no usable `Retry-After`. */
  retryDelayMs: number;
  maxRetryDelayMs: number;
  minRequestGapMs: number;
};

/** One read: the parsed JSON body of a 200 answer. */
export type BookstackJson = { body: unknown };

/** The route (an item) does not exist or is not visible to the token's user
 * (404); the caller decides whether that is a gone item or a bad listing. */
export class BookstackNotFound {
  readonly kind = "not_found" as const;
}

export function isNotFound(value: unknown): value is BookstackNotFound {
  return value instanceof BookstackNotFound;
}

/** One page of a list: its parsed items and the list's `total`. */
export type BookstackListPage<T> = { items: T[]; total: number };

/** Narrows a `pages` listing; the filters combine. */
export type ListPagesParams = {
  offset: number;
  bookId?: number;
  chapterId?: number;
  pageId?: number;
  /** Text the page name must contain. `\`, `%` and `_` in it are literal. */
  nameLike?: string;
};

/** Narrows a `books` listing. */
export type ListBooksFilter = {
  /** Text the book name must contain. `\`, `%` and `_` in it are literal. */
  nameLike?: string;
};

/** Narrows a `chapters` listing; the filters combine. */
export type ListChaptersFilter = ListBooksFilter & {
  bookId?: number;
};

export type BookstackClient = {
  /**
   * A GET of an API route such as `books`, `pages` or `pages/<id>`. The URL is
   * `<siteBase>/api/<route>?<params>` with no trailing slash and the token only
   * in the `Authorization` header. A 404 on any route except the probe route
   * ({@link PROBE_ROUTE}) is {@link BookstackNotFound}.
   */
  getJson(
    route: string,
    params?: Record<string, string | number>,
  ): Promise<BookstackJson | BookstackNotFound>;
  /** Requests this client has issued, retries included. */
  requestCount(): number;
  /** `books?count=500&offset=<offset>&sort=+id` and the filter given. */
  listBooks(
    offset: number,
    filter?: ListBooksFilter,
  ): Promise<BookstackListPage<BookstackBook>>;
  /** `chapters?count=500&offset=<offset>&sort=+id` and the filters given. */
  listChapters(
    offset: number,
    filter?: ListChaptersFilter,
  ): Promise<BookstackListPage<BookstackChapter>>;
  /** `pages?count=500&offset=<offset>&sort=+id` and the filters given. */
  listPages(
    params: ListPagesParams,
  ): Promise<BookstackListPage<BookstackPageListItem>>;
  /** `pages/<id>`; `null` when the page is gone or hidden (404). */
  getPage(id: number): Promise<BookstackPage | null>;
  /** `books/<id>`; `null` on 404. */
  getBook(id: number): Promise<BookstackBook | null>;
  /** `chapters/<id>`; `null` on 404. */
  getChapter(id: number): Promise<BookstackChapter | null>;
  /** `books?count=1`: succeeds when the site is BookStack and the token works. */
  probe(): Promise<void>;
};

export type CreateBookstackClientInput = {
  /** The host fetch scope: it owns the address policy. */
  fetch: typeof fetch;
  /** A site base as `parseSiteUrl` returns it (re-validated here). */
  siteBase: string;
  /** The API token id; sent only in the `Authorization` header. */
  tokenId: string;
  /** The API token secret; sent only in the `Authorization` header. */
  tokenSecret: string;
  /** Test seams. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
  limits?: Partial<ClientLimits>;
};

/**
 * The readiness route: a 404 here means there is no BookStack API at the
 * address (a site that is not BookStack, or one with the API disabled), so it
 * is `NOT_A_BOOKSTACK_SITE`. A 404 on any other route is the caller's to read
 * (a gone item).
 */
export const PROBE_ROUTE = "books";

/** `books`, `pages`, or `pages/<id>`: nothing else is ever requested. */
const ROUTE = /^[a-z]+(?:\/[1-9][0-9]{0,9})?$/;
/** `count`, or `filter[field]` and `filter[field:op]`. */
const PARAM_NAME = /^[a-z_]+(?:\[[a-z_]+(?::[a-z]+)?\])?$/;
/** Real tokens are 32 characters. */
const MAX_TOKEN_PART_LENGTH = 256;
/** Printable ASCII without space: safe in a header value. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

class Timeout {}

/**
 * The host's endpoint policy refused a request or a redirect target (a
 * cross-origin `Location`, a non-https or non-public one). The host throws its
 * own `EndpointPolicyError` instead of returning the 3xx response, so the
 * 3xx check below never sees it. A connector package cannot import backend
 * code: the error is recognised by its stable `code`, directly or on `cause`,
 * as the other connectors do.
 */
function isEndpointNotAllowed(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ((error as { code?: unknown }).code === "ENDPOINT_NOT_ALLOWED") {
    return true;
  }
  const cause = (error as { cause?: unknown }).cause;
  return (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { code?: unknown }).code === "ENDPOINT_NOT_ALLOWED"
  );
}

/** Rejects when the signal aborts, so a fetch or read that ignores it cannot hang. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new Timeout());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Timeout());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is being thrown away; a failed cancel changes nothing.
  }
}

/**
 * Reads at most `maxBytes` bytes and cancels the stream the moment one more
 * arrives, so a hostile body is never fully read. Over the cap is `TOO_LARGE`.
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    /^\d+$/.test(declared.trim()) &&
    Number(declared.trim()) > maxBytes
  ) {
    await discard(response);
    throw new BookstackError("TOO_LARGE");
  }
  const body = response.body;
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        throw new BookstackError("TOO_LARGE");
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // Already failing; the original error is what matters.
    }
    throw error;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Milliseconds to wait before retrying a 429: a `Retry-After` header (whole
 * seconds or an HTTP date) wins, otherwise the fixed delay; always capped.
 */
function rateLimitDelayMs(
  response: Response,
  now: () => number,
  limits: ClientLimits,
): number {
  const fallback = Math.min(limits.retryDelayMs, limits.maxRetryDelayMs);
  const header = response.headers.get("retry-after")?.trim();
  if (!header) return fallback;
  if (/^\d+$/.test(header)) {
    // Digits of any length are honoured and capped (a huge value is Infinity).
    return Math.min(Number(header) * 1000, limits.maxRetryDelayMs);
  }
  // An HTTP date names a weekday and month; `Date.parse` alone also accepts
  // strings such as "-5" or "1.5" as odd dates.
  const at = /^[A-Za-z]{3}, /.test(header) ? Date.parse(header) : Number.NaN;
  if (!Number.isNaN(at)) {
    return Math.min(Math.max(0, at - now()), limits.maxRetryDelayMs);
  }
  return fallback;
}

function buildUrl(
  siteBase: string,
  route: string,
  params: Record<string, string | number> | undefined,
): string {
  if (!ROUTE.test(route)) throw new BookstackError("CONFIG_INVALID");
  const parts: string[] = [];
  for (const [name, value] of Object.entries(params ?? {})) {
    if (!PARAM_NAME.test(name)) throw new BookstackError("CONFIG_INVALID");
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new BookstackError("CONFIG_INVALID");
    }
    if (typeof value !== "string" && typeof value !== "number") {
      throw new BookstackError("CONFIG_INVALID");
    }
    parts.push(
      `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`,
    );
  }
  const query = parts.length === 0 ? "" : `?${parts.join("&")}`;
  return `${siteBase}/api/${route}${query}`;
}

type RawResponse = { status: number; bytes: Uint8Array };

/**
 * A read-only client for a BookStack site's REST API. Every URL is built from
 * the validated site base, a fixed route shape and fixed parameter names, and
 * nothing in a response body is ever requested, so the token goes only to the
 * site's own origin. It travels in the `Authorization` header and nowhere else,
 * and no redirect is followed: a 3xx is `BLOCKED_ENDPOINT`. Every failure is a
 * {@link BookstackError} with a fixed message: the site address, the token and
 * the body are never forwarded, no `cause` is set and nothing is logged.
 */
export function createBookstackClient(
  input: CreateBookstackClientInput,
): BookstackClient {
  const siteBase = parseSiteUrl(input.siteBase);
  const maxBytes = input.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const now = input.now ?? Date.now;
  const external = input.signal;
  const timeoutMs = input.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const limits: ClientLimits = {
    maxRequests: MAX_REQUESTS,
    maxRetries: MAX_RETRIES,
    retryDelayMs: RETRY_DELAY_MS,
    maxRetryDelayMs: MAX_RETRY_DELAY_MS,
    minRequestGapMs: MIN_REQUEST_GAP_MS,
    ...input.limits,
  };

  let requestCount = 0;
  let lastRequestAt: number | null = null;

  function authorization(): string {
    const { tokenId, tokenSecret } = input;
    if (
      typeof tokenId !== "string" ||
      typeof tokenSecret !== "string" ||
      tokenId.length === 0 ||
      tokenSecret.length === 0 ||
      tokenId.length > MAX_TOKEN_PART_LENGTH ||
      tokenSecret.length > MAX_TOKEN_PART_LENGTH ||
      !HEADER_SAFE.test(tokenId) ||
      !HEADER_SAFE.test(tokenSecret) ||
      tokenId.includes(":")
    ) {
      throw new BookstackError("BAD_CREDENTIALS");
    }
    return `Token ${tokenId}:${tokenSecret}`;
  }

  function wait(ms: number): Promise<void> {
    if (input.sleep) return input.sleep(ms);
    // Already cancelled: no abort event will come, so do not sleep the delay.
    if (external?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        external?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      external?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** One logical GET. It owns the budget, the gap, the retries and the
   * 3xx/429/network outcomes; a 200 body is read (capped), every other final
   * status is handed back without its body. */
  async function perform(
    url: string,
    headers: Record<string, string>,
  ): Promise<RawResponse> {
    let attempt = 0;
    for (;;) {
      if (external?.aborted) throw new BookstackError("SITE_UNREACHABLE");
      // Checked before anything is sent, so the ceiling is never exceeded.
      if (requestCount >= limits.maxRequests) {
        throw new BookstackError("TOO_LARGE");
      }
      requestCount += 1;
      if (lastRequestAt !== null) {
        const elapsed = now() - lastRequestAt;
        if (elapsed < limits.minRequestGapMs) {
          await wait(limits.minRequestGapMs - elapsed);
          if (external?.aborted) throw new BookstackError("SITE_UNREACHABLE");
        }
      }

      const controller = new AbortController();
      const signal = controller.signal;
      const timer = setTimeout(
        () => controller.abort(new Timeout()),
        timeoutMs,
      );
      const onExternalAbort = () => controller.abort(new Timeout());
      external?.addEventListener("abort", onExternalAbort, { once: true });

      let retry = false;
      let waitMs = Math.min(500 * (attempt + 1), limits.maxRetryDelayMs);
      try {
        const response = await abortable(
          input.fetch(url, {
            method: "GET",
            headers,
            // The host scope follows a cross-origin redirect unless told not
            // to. `manual` hands any 3xx back, which is refused below: the
            // token never follows a redirect and no endpoint is reached
            // indirectly.
            redirect: "manual",
            signal,
          }),
          signal,
        );
        const { status } = response;
        if (
          response.type === "opaqueredirect" ||
          (status >= 300 && status < 400)
        ) {
          await discard(response);
          throw new BookstackError("BLOCKED_ENDPOINT");
        }
        const retryable = status === 429 || (status >= 500 && status <= 599);
        if (retryable && attempt < limits.maxRetries) {
          if (status === 429) waitMs = rateLimitDelayMs(response, now, limits);
          await discard(response);
          retry = true;
        } else if (status === 429) {
          await discard(response);
          throw new BookstackError("RATE_LIMITED");
        } else if (status === 200) {
          return {
            status,
            bytes: await readCapped(response, maxBytes, signal),
          };
        } else {
          await discard(response);
          return { status, bytes: new Uint8Array(0) };
        }
      } catch (error) {
        if (error instanceof BookstackError) throw error;
        // A refusal is a decision, never retried. Nothing of the host's error
        // (its message, its target) is kept.
        if (isEndpointNotAllowed(error)) {
          throw new BookstackError("BLOCKED_ENDPOINT");
        }
        if (external?.aborted) throw new BookstackError("SITE_UNREACHABLE");
        if (attempt >= limits.maxRetries) {
          throw new BookstackError("SITE_UNREACHABLE");
        }
        retry = true;
      } finally {
        clearTimeout(timer);
        external?.removeEventListener("abort", onExternalAbort);
        // The gap is measured from the end of the response, body included.
        lastRequestAt = now();
      }
      if (retry) {
        await wait(waitMs);
        attempt += 1;
      }
    }
  }

  async function getJson(
    route: string,
    params?: Record<string, string | number>,
  ): Promise<BookstackJson | BookstackNotFound> {
    const header = authorization();
    const url = buildUrl(siteBase, route, params);
    const { status, bytes } = await perform(url, {
      Accept: "application/json",
      Authorization: header,
      "User-Agent": BOOKSTACK_USER_AGENT,
    });
    if (status === 200) {
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder("utf-8").decode(bytes));
      } catch {
        throw new BookstackError("NOT_A_BOOKSTACK_SITE");
      }
      return { body };
    }
    if (status === 401) throw new BookstackError("BAD_CREDENTIALS");
    if (status === 403) throw new BookstackError("NO_API_ACCESS");
    if (status === 404) {
      if (route === PROBE_ROUTE)
        throw new BookstackError("NOT_A_BOOKSTACK_SITE");
      return new BookstackNotFound();
    }
    throw new BookstackError("BAD_RESPONSE");
  }

  function checkOffset(offset: number): void {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new BookstackError("CONFIG_INVALID");
    }
  }

  function checkId(id: number | undefined): void {
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) {
      throw new BookstackError("CONFIG_INVALID");
    }
  }

  /** A list answer; a 404 on a list route is not "no items". */
  async function list<T>(
    route: string,
    params: Record<string, string | number>,
    parse: (raw: unknown) => T,
  ): Promise<BookstackListPage<T>> {
    const res = await getJson(route, params);
    if (isNotFound(res)) throw new BookstackError("BAD_RESPONSE");
    const { data, total } = parseListEnvelope(res.body);
    return { items: data.map((entry) => parse(entry)), total };
  }

  /** One item; `null` on 404, BAD_RESPONSE if the site answers another one. */
  async function read<T extends { id: number }>(
    route: string,
    id: number,
    parse: (raw: unknown) => T,
  ): Promise<T | null> {
    checkId(id);
    const res = await getJson(`${route}/${id}`);
    if (isNotFound(res)) return null;
    const item = parse(res.body);
    if (item.id !== id) throw new BookstackError("BAD_RESPONSE");
    return item;
  }

  function listParams(offset: number): Record<string, string | number> {
    checkOffset(offset);
    return { count: PAGE_SIZE, offset, sort: "+id" };
  }

  /** The `name:like` filter: `\`, `%` and `_` are LIKE syntax, so they are
   * escaped and the text is literal. */
  function addNameLike(
    query: Record<string, string | number>,
    nameLike: string | undefined,
  ): void {
    if (nameLike === undefined) return;
    if (nameLike === "") throw new BookstackError("CONFIG_INVALID");
    const escaped = nameLike.replace(/[\\%_]/g, "\\$&");
    query["filter[name:like]"] = `%${escaped}%`;
  }

  return {
    getJson,
    requestCount: () => requestCount,
    async listBooks(offset, filter) {
      const query = listParams(offset);
      addNameLike(query, filter?.nameLike);
      return list("books", query, parseBook);
    },
    async listChapters(offset, filter) {
      const query = listParams(offset);
      checkId(filter?.bookId);
      if (filter?.bookId !== undefined)
        query["filter[book_id]"] = filter.bookId;
      addNameLike(query, filter?.nameLike);
      return list("chapters", query, parseChapter);
    },
    async listPages(params) {
      const query = listParams(params.offset);
      checkId(params.bookId);
      checkId(params.chapterId);
      checkId(params.pageId);
      if (params.bookId !== undefined) {
        query["filter[book_id]"] = params.bookId;
      }
      if (params.chapterId !== undefined) {
        query["filter[chapter_id]"] = params.chapterId;
      }
      if (params.pageId !== undefined) query["filter[id]"] = params.pageId;
      addNameLike(query, params.nameLike);
      return list("pages", query, parsePageListItem);
    },
    getPage: (id) => read("pages", id, parsePage),
    getBook: (id) => read("books", id, parseBook),
    getChapter: (id) => read("chapters", id, parseChapter),
    async probe() {
      const res = await getJson(PROBE_ROUTE, { count: 1 });
      // The probe route's 404 already threw; this narrows the type.
      if (isNotFound(res)) throw new BookstackError("NOT_A_BOOKSTACK_SITE");
      parseListEnvelope(res.body);
    },
  };
}
