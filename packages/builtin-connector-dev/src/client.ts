import { DevError } from "./errors";
import {
  DEV_USER_AGENT,
  MAX_REQUESTS,
  MAX_RESPONSE_BYTES,
  MAX_RETRIES,
  MAX_RETRY_DELAY_MS,
  MIN_REQUEST_GAP_MS,
  PER_PAGE,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAY_MS,
} from "./limits";
import {
  parseArticle,
  parseArticleList,
  parseOrg,
  parseUser,
  type DevArticle,
  type DevArticleListItem,
  type DevOrg,
  type DevUser,
} from "./model";

/** Limits a test may lower; production uses the constants in `limits.ts`. */
export type ClientLimits = {
  maxRequests: number;
  maxRetries: number;
  /** Wait before retrying a 429 that carries no usable `Retry-After`. */
  retryDelayMs: number;
  maxRetryDelayMs: number;
  minRequestGapMs: number;
};

/**
 * One read: a 200 with its parsed JSON body, or a 404 (`body` is `null`). The
 * caller decides what a 404 means (a gone article, an unknown organization).
 */
export type DevJson = { status: 200 | 404; body: unknown };

/** Calls must be made sequentially: the request gap and count are read before each await. */
export type DevClient = {
  /**
   * A GET of an API path such as `articles`, `articles/<id>`,
   * `articles/<username>/<slug>` or `organizations/<slug>/articles`. The URL
   * is `https://dev.to/api/<path>?<params>` with no trailing slash; every
   * segment is validated first (else `CONFIG_INVALID`, nothing sent). The key,
   * when there is one, travels only in the `api-key` header.
   */
  getJson(
    path: string,
    params?: Record<string, string | number>,
  ): Promise<DevJson>;
  /** Requests this client has issued, retries included. */
  requestCount(): number;
  /** One page of a user's published articles. An unknown user is an empty page. */
  listUserArticles(
    username: string,
    page: number,
  ): Promise<DevArticleListItem[]>;
  /** One page of an organization's articles; an unknown organization is `NOT_FOUND`. */
  listOrgArticles(slug: string, page: number): Promise<DevArticleListItem[]>;
  /** One page of the key's own articles. Keyed client only (else `CONFIG_INVALID`). */
  listOwnArticles(
    scope: "published" | "unpublished",
    page: number,
  ): Promise<DevArticleListItem[]>;
  /** A single article with its body; `null` when it does not exist (404). */
  getArticle(id: number): Promise<DevArticle | null>;
  getArticleBySlug(username: string, slug: string): Promise<DevArticle | null>;
  /** `username` and `name` only (the lookup's `email` is never read); `null` for 404. */
  getUser(username: string): Promise<DevUser | null>;
  getOrg(slug: string): Promise<DevOrg | null>;
  /** The key's own account. Keyed client only (else `CONFIG_INVALID`). */
  getMe(): Promise<DevUser>;
};

export type CreateDevClientInput = {
  /** The host fetch scope: it owns the address policy. */
  fetch: typeof fetch;
  /** The DEV API key; sent only in the `api-key` header. Absent: public. */
  apiKey?: string;
  /** Test seams. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
  limits?: Partial<ClientLimits>;
};

/** The only host this connector ever talks to. */
const BASE = "https://dev.to/api";
const ACCEPT = "application/vnd.forem.api-v1+json";

const ID = /^[1-9][0-9]{0,9}$/;
/** Usernames and organization slugs. */
const NAME = /^[A-Za-z0-9_]{1,30}$/;
/** Article slugs. */
const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const ME_SCOPES = new Set(["published", "unpublished", "all"]);
/** Query parameter names. */
const PARAM_NAME = /^[a-z_]+$/;
/** Keys are about 24 characters. */
const MAX_KEY_LENGTH = 256;
/** Printable ASCII without space: safe in a header value. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/** Whether `path` is one of the routes this connector reads, segment by segment. */
function isValidPath(path: string): boolean {
  const parts = path.split("/");
  const [head, a, b, ...rest] = parts;
  if (rest.length > 0) return false;
  if (head === "articles") {
    if (a === undefined) return true;
    if (b === undefined) return a === "me" || ID.test(a);
    if (a === "me") return ME_SCOPES.has(b);
    return NAME.test(a) && SLUG.test(b);
  }
  if (head === "organizations") {
    if (a === undefined || !NAME.test(a)) return false;
    return b === undefined || b === "articles";
  }
  if (head === "users") {
    return b === undefined && (a === "by_username" || a === "me");
  }
  return false;
}

class Timeout {}

/**
 * The host's endpoint policy refused a request or a redirect target. The host
 * throws its own `EndpointPolicyError` instead of returning the 3xx response,
 * so the 3xx check below never sees it. A connector package cannot import
 * backend code: the error is recognised by its stable `code`, directly or on
 * `cause`, as the other connectors do.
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
    throw new DevError("TOO_LARGE");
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
        throw new DevError("TOO_LARGE");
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
  path: string,
  params: Record<string, string | number> | undefined,
): string {
  if (!isValidPath(path)) throw new DevError("CONFIG_INVALID");
  const parts: string[] = [];
  for (const [name, value] of Object.entries(params ?? {})) {
    if (!PARAM_NAME.test(name)) throw new DevError("CONFIG_INVALID");
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new DevError("CONFIG_INVALID");
    }
    if (typeof value !== "string" && typeof value !== "number") {
      throw new DevError("CONFIG_INVALID");
    }
    parts.push(
      `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`,
    );
  }
  const query = parts.length === 0 ? "" : `?${parts.join("&")}`;
  return `${BASE}/${path}${query}`;
}

type RawResponse = { status: number; bytes: Uint8Array };

/**
 * A read-only client for the dev.to (Forem v1) API. Every URL is built from the
 * constant host, a validated path and fixed parameter names, and nothing in a
 * response body is ever requested, so the key goes only to `dev.to`. It travels
 * in the `api-key` header and nowhere else, and no redirect is followed: a 3xx
 * is `BLOCKED_ENDPOINT`. Every failure is a {@link DevError} with a fixed
 * message: the key, the address and the body are never forwarded, no `cause` is
 * set and nothing is logged.
 */
export function createDevClient(input: CreateDevClientInput): DevClient {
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

  /** The key supplied, validated, or `null` for the public client. */
  function keyHeader(): string | null {
    const { apiKey } = input;
    if (apiKey === undefined) return null;
    if (
      typeof apiKey !== "string" ||
      apiKey.length === 0 ||
      apiKey.length > MAX_KEY_LENGTH ||
      !HEADER_SAFE.test(apiKey)
    ) {
      throw new DevError("BAD_CREDENTIALS");
    }
    return apiKey;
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
      if (external?.aborted) throw new DevError("SITE_UNREACHABLE");
      // Checked before anything is sent, so the ceiling is never exceeded.
      if (requestCount >= limits.maxRequests) {
        throw new DevError("TOO_LARGE");
      }
      requestCount += 1;
      if (lastRequestAt !== null) {
        const elapsed = now() - lastRequestAt;
        if (elapsed < limits.minRequestGapMs) {
          await wait(limits.minRequestGapMs - elapsed);
          if (external?.aborted) throw new DevError("SITE_UNREACHABLE");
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
            // key never follows a redirect and no endpoint is reached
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
          throw new DevError("BLOCKED_ENDPOINT");
        }
        const retryable = status === 429 || (status >= 500 && status <= 599);
        if (retryable && attempt < limits.maxRetries) {
          if (status === 429) waitMs = rateLimitDelayMs(response, now, limits);
          await discard(response);
          retry = true;
        } else if (status === 429) {
          await discard(response);
          throw new DevError("RATE_LIMITED");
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
        if (error instanceof DevError) throw error;
        // A refusal is a decision, never retried. Nothing of the host's error
        // (its message, its target) is kept.
        if (isEndpointNotAllowed(error)) {
          throw new DevError("BLOCKED_ENDPOINT");
        }
        if (external?.aborted) throw new DevError("SITE_UNREACHABLE");
        if (attempt >= limits.maxRetries) {
          throw new DevError("SITE_UNREACHABLE");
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
    path: string,
    params?: Record<string, string | number>,
  ): Promise<DevJson> {
    const key = keyHeader();
    const url = buildUrl(path, params);
    const headers: Record<string, string> = {
      Accept: ACCEPT,
      "User-Agent": DEV_USER_AGENT,
    };
    if (key !== null) headers["api-key"] = key;
    const { status, bytes } = await perform(url, headers);
    if (status === 200) {
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder("utf-8").decode(bytes));
      } catch {
        throw new DevError("BAD_RESPONSE");
      }
      return { status: 200, body };
    }
    // Only a request that carried a key can have a bad one; for the public
    // client a 401 or 403 is simply not what DEV is documented to answer.
    if ((status === 401 || status === 403) && key !== null) {
      throw new DevError("BAD_CREDENTIALS");
    }
    if (status === 404) return { status: 404, body: null };
    throw new DevError("BAD_RESPONSE");
  }

  /** Throws `CONFIG_INVALID` for a client without a key, before any request. */
  function requireKey(): void {
    if (input.apiKey === undefined) throw new DevError("CONFIG_INVALID");
  }

  function pageParams(page: number): Record<string, number> {
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new DevError("CONFIG_INVALID");
    }
    return { per_page: PER_PAGE, page };
  }

  /** A list route: a 404 is never an empty list (that would look complete). */
  async function list(
    path: string,
    params: Record<string, string | number>,
  ): Promise<DevArticleListItem[]> {
    const result = await getJson(path, params);
    if (result.status === 404) throw new DevError("NOT_FOUND");
    return parseArticleList(result.body);
  }

  /** A single read: 404 is `null` and its (absent) body is never looked at. */
  async function read<T>(
    path: string,
    params: Record<string, string | number> | undefined,
    parse: (body: unknown) => T,
  ): Promise<T | null> {
    const result = await getJson(path, params);
    if (result.status === 404) return null;
    return parse(result.body);
  }

  return {
    getJson,
    requestCount: () => requestCount,
    listUserArticles: async (username, page) => {
      if (!NAME.test(username)) throw new DevError("CONFIG_INVALID");
      return list("articles", { username, ...pageParams(page) });
    },
    listOrgArticles: async (slug, page) =>
      list(`organizations/${slug}/articles`, pageParams(page)),
    listOwnArticles: async (scope, page) => {
      requireKey();
      return list(`articles/me/${scope}`, pageParams(page));
    },
    getArticle: (id) => read(`articles/${id}`, undefined, parseArticle),
    getArticleBySlug: (username, slug) =>
      read(`articles/${username}/${slug}`, undefined, parseArticle),
    getUser: async (username) => {
      if (!NAME.test(username)) throw new DevError("CONFIG_INVALID");
      return read("users/by_username", { url: username }, parseUser);
    },
    getOrg: (slug) => read(`organizations/${slug}`, undefined, parseOrg),
    getMe: async () => {
      requireKey();
      const me = await read("users/me", undefined, parseUser);
      // The key's own account always exists; anything else is not DEV's contract.
      if (me === null) throw new DevError("BAD_RESPONSE");
      return me;
    },
  };
}
