/**
 * An in-process fake of the dev.to (Forem API v1) endpoints this connector
 * uses, exposed as a `fetch`. There are no sockets: the fake is a function over
 * `(url, init)` that records every request and answers from a
 * {@link FakeDevState}. Behaviour verified against dev.to on 2026-11-29 (no
 * key); anything else is marked ASSUMPTION and has not been checked against
 * the live service:
 *
 * - the only host is `dev.to`; routes live under `/api/...`. The trailing-slash
 *   form of a list route answers 200 as well (no redirect). A method other
 *   than GET is 405;
 * - without `Accept: application/vnd.forem.api-v1+json` the answer still
 *   comes, with a `warning` response header (the V0 beta notice);
 * - lists (`/api/articles?username=`, `/api/organizations/<slug>/articles`)
 *   answer a plain JSON array, newest first, with no envelope. `per_page`
 *   defaults to 30 and clamps to 1..1000, `page` starts at 1. An unknown
 *   username answers 200 `[]`. Paging beyond the offset limit answers
 *   `{"error":"Pagination offset limited to 30000 ...","status":400}` with the
 *   HTTP status in `offsetLimitStatus` (ASSUMPTION: 400 and `offset >` the
 *   limit; the real status and boundary are not verified). ASSUMPTION: an
 *   unknown organization slug on the list route is 404, as on the plain
 *   organization route;
 * - list items carry `tag_list` as an ARRAY and `tags` as a comma STRING and
 *   no body; single reads (`/api/articles/<id>`, `/api/articles/<user>/<slug>`)
 *   swap them (`tag_list` a STRING, `tags` an ARRAY) and add `body_html` and
 *   `body_markdown`. Unpublished articles are 404 on a single read
 *   (ASSUMPTION for own drafts, see the spec's open facts);
 * - a missing resource is 404 `{"error":"not found","status":404}`;
 * - `/api/users/by_username?url=<u>` answers the user object, which carries an
 *   `email` field the connector must never surface; 404 when unknown;
 * - with the key in the `api-key` header: `/api/users/me` and
 *   `/api/articles/me`, `/me/published`, `/me/unpublished`, `/me/all` serve the
 *   key's account. Without a key or with a wrong one these are 401
 *   `{"error":"unauthorized","status":401}`. Verified with a real key on
 *   2026-11-30: `me/*` list items carry `body_markdown` and `published` and do
 *   NOT carry `edited_at`, `created_at` or `body_html` (the public lists and
 *   the single reads do carry `edited_at`). A key in the query string is
 *   ignored.
 *
 * Faults (status overrides, network errors, hangs, redirects), header
 * mutations, a `beforeRequest` hook and direct state mutation are available to
 * a test, in the style of `fake-bookstack.ts`.
 */

export type FakeUser = {
  username: string;
  name?: string;
  /** Served by the user lookups; the connector must never surface it. */
  email?: string;
  raw?: Record<string, unknown>;
};

export type FakeOrganization = {
  slug: string;
  name?: string;
  raw?: Record<string, unknown>;
};

export type FakeArticle = {
  id: number;
  /** The author's username. */
  username: string;
  /** The organization slug the article was published under. */
  organization?: string;
  title?: string;
  slug?: string;
  description?: string;
  /** `false` is a draft: absent from public lists, 404 on single reads. */
  published?: boolean;
  published_at?: string;
  /** `null` is "never edited" and is served as `null`. */
  edited_at?: string | null;
  url?: string;
  canonical_url?: string;
  tags?: string[];
  body_html?: string;
  body_markdown?: string;
  reading_time_minutes?: number;
  /** Merged over every served shape last, so a test can serve hostile values. */
  raw?: Record<string, unknown>;
  /** Merged over the list shape only. */
  listRaw?: Record<string, unknown>;
  /** Merged over the single-read shape only. */
  singleRaw?: Record<string, unknown>;
};

export type FakeDevState = {
  users: FakeUser[];
  organizations: FakeOrganization[];
  articles: FakeArticle[];
  /** Paging past this offset answers the offset-limit error. */
  maxOffset: number;
  /** HTTP status of the offset-limit error body. */
  offsetLimitStatus: number;
};

export type FakeDevOptions = {
  /** The accepted API key; default {@link DEFAULT_API_KEY}. */
  apiKey?: string;
  /** The username the accepted key belongs to; default `"ben"`. */
  account?: string;
  users?: FakeUser[];
  organizations?: FakeOrganization[];
  articles?: FakeArticle[];
  maxOffset?: number;
  offsetLimitStatus?: number;
  /** Runs before each request is served; may mutate the state. */
  beforeRequest?: (request: RecordedRequest, fake: FakeDev) => void;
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

export type FakeDev = {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  /** The live state; mutate it directly or through {@link setState}. */
  state: FakeDevState;
  setState(state: Partial<FakeDevState>): void;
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
  onBeforeRequest(hook: FakeDevOptions["beforeRequest"]): void;
};

/** A key shaped like a real one (24 alphanumeric characters). */
export const DEFAULT_API_KEY = "Zk3Rw8NvYp5TqL2mBx7HcJd4";

export const DEV_HOST = "dev.to";

/**
 * A slug of exactly `length` characters in the real alphabet. Real dev.to
 * slugs run past 100 characters (up to at least 210 were seen on a busy
 * account), so tests use this to exercise long ones.
 */
export function longSlug(length: number): string {
  const tail = "-1a2b";
  return (
    `${"long-slug-".repeat(Math.ceil(length / 10))}`.slice(
      0,
      Math.max(0, length - tail.length),
    ) + tail.slice(0, length)
  );
}
export const FOREM_V1_ACCEPT = "application/vnd.forem.api-v1+json";

const DEFAULT_PER_PAGE = 30;
const MAX_PER_PAGE = 1000;
const DATE = "2026-01-01T00:00:00Z";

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

function notFound(): Response {
  return json({ error: "not found", status: 404 }, 404);
}

function unauthorized(): Response {
  return json({ error: "unauthorized", status: 401 }, 401);
}

function lower(value: string): string {
  return value.toLowerCase();
}

export function createFakeDev(options: FakeDevOptions = {}): FakeDev {
  const apiKey = options.apiKey ?? DEFAULT_API_KEY;
  const account = options.account ?? "ben";
  const state: FakeDevState = {
    users: options.users ?? [],
    organizations: options.organizations ?? [],
    articles: options.articles ?? [],
    maxOffset: options.maxOffset ?? 30_000,
    offsetLimitStatus: options.offsetLimitStatus ?? 400,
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

  function userObject(username: string): Record<string, unknown> | null {
    const user = state.users.find((u) => lower(u.username) === lower(username));
    if (user === undefined) return null;
    return {
      type_of: "user",
      id: 1000 + state.users.indexOf(user),
      username: user.username,
      name: user.name ?? `${user.username} Name`,
      twitter_username: null,
      github_username: user.username,
      summary: null,
      location: null,
      website_url: null,
      joined_at: "Jan 1, 2026",
      profile_image: `https://media2.dev.to/${user.username}.png`,
      email: user.email ?? `${user.username}@private.invalid`,
      ...user.raw,
    };
  }

  function organizationObject(slug: string): Record<string, unknown> | null {
    const org = state.organizations.find((o) => lower(o.slug) === lower(slug));
    if (org === undefined) return null;
    return {
      type_of: "organization",
      username: org.slug,
      name: org.name ?? `${org.slug} Org`,
      summary: null,
      url: null,
      joined_at: "2026-01-01T00:00:00Z",
      ...org.raw,
    };
  }

  function userRef(article: FakeArticle): Record<string, unknown> {
    const user = state.users.find(
      (u) => lower(u.username) === lower(article.username),
    );
    return {
      name: user?.name ?? `${article.username} Name`,
      username: article.username,
      twitter_username: null,
      github_username: article.username,
      user_id: 1000 + (user ? state.users.indexOf(user) : 0),
      website_url: null,
      profile_image: `https://media2.dev.to/${article.username}.png`,
      profile_image_90: `https://media2.dev.to/${article.username}_90.png`,
    };
  }

  function slugOf(a: FakeArticle): string {
    return a.slug ?? `article-${a.id}`;
  }

  /** The keys list items and single reads share. */
  function common(a: FakeArticle): Record<string, unknown> {
    const publishedAt = a.published_at ?? DATE;
    const url = a.url ?? `https://${DEV_HOST}/${a.username}/${slugOf(a)}`;
    const out: Record<string, unknown> = {
      type_of: "article",
      id: a.id,
      title: a.title ?? `Article ${a.id}`,
      description: a.description ?? `About article ${a.id}`,
      readable_publish_date: "Jan 1",
      slug: slugOf(a),
      path: `/${a.username}/${slugOf(a)}`,
      url,
      comments_count: 0,
      public_reactions_count: 0,
      collection_id: null,
      published_timestamp: publishedAt,
      language: "en",
      subforem_id: null,
      positive_reactions_count: 0,
      cover_image: null,
      social_image: `https://${DEV_HOST}/social/${a.id}.png`,
      canonical_url: a.canonical_url ?? url,
      created_at: publishedAt,
      edited_at: a.edited_at === undefined ? null : a.edited_at,
      crossposted_at: null,
      published_at: publishedAt,
      last_comment_at: publishedAt,
      reading_time_minutes: a.reading_time_minutes ?? 3,
      user: userRef(a),
    };
    if (a.organization !== undefined) {
      const org = organizationObject(a.organization);
      out.organization = {
        name: (org?.name as string | undefined) ?? `${a.organization} Org`,
        username: a.organization,
        slug: a.organization,
        profile_image: `https://media2.dev.to/${a.organization}.png`,
        profile_image_90: `https://media2.dev.to/${a.organization}_90.png`,
      };
    }
    return out;
  }

  /** A list item: `tag_list` an array, `tags` a comma string, no body. */
  function listObject(
    a: FakeArticle,
    withBody: boolean,
  ): Record<string, unknown> {
    const tags = a.tags ?? [];
    return {
      ...common(a),
      tag_list: tags,
      tags: tags.join(", "),
      ...(withBody
        ? {
            body_markdown: a.body_markdown ?? `Body ${a.id}`,
            published: a.published !== false,
          }
        : {}),
      ...a.raw,
      ...a.listRaw,
    };
  }

  /** A `me/*` list item: a list item without the keys that route lacks. */
  function ownListObject(a: FakeArticle): Record<string, unknown> {
    const out = listObject(a, true);
    delete out.edited_at;
    delete out.created_at;
    return out;
  }

  /** A single read: `tag_list` a string, `tags` an array, with bodies. */
  function singleObject(a: FakeArticle): Record<string, unknown> {
    const tags = a.tags ?? [];
    return {
      ...common(a),
      tag_list: tags.join(", "),
      tags,
      body_html: a.body_html ?? `<p>Body ${a.id}</p>`,
      body_markdown: a.body_markdown ?? `Body ${a.id}`,
      ...a.raw,
      ...a.singleRaw,
    };
  }

  /** Newest first by publication time, then by id. */
  function newestFirst(list: FakeArticle[]): FakeArticle[] {
    return [...list].sort((x, y) => {
      const byDate = (y.published_at ?? DATE).localeCompare(
        x.published_at ?? DATE,
      );
      return byDate !== 0 ? byDate : y.id - x.id;
    });
  }

  function page(
    request: RecordedRequest,
    rows: FakeArticle[],
    withBody: boolean,
  ): Response {
    const askedPer = Number(request.query.per_page ?? DEFAULT_PER_PAGE);
    const perPage = Number.isFinite(askedPer)
      ? Math.min(MAX_PER_PAGE, Math.max(1, Math.trunc(askedPer)))
      : DEFAULT_PER_PAGE;
    const askedPage = Number(request.query.page ?? 1);
    const pageNo = Number.isFinite(askedPage)
      ? Math.max(1, Math.trunc(askedPage))
      : 1;
    const offset = (pageNo - 1) * perPage;
    if (offset > state.maxOffset) {
      return json(
        {
          error: `Pagination offset limited to ${state.maxOffset} (page ${pageNo}, per_page ${perPage})`,
          status: state.offsetLimitStatus,
        },
        state.offsetLimitStatus,
      );
    }
    return json(
      newestFirst(rows)
        .slice(offset, offset + perPage)
        .map((a) => (withBody ? ownListObject(a) : listObject(a, false))),
    );
  }

  function accountArticles(): FakeArticle[] {
    return state.articles.filter((a) => lower(a.username) === lower(account));
  }

  function serve(request: RecordedRequest): Response {
    if (request.host !== DEV_HOST) {
      return new Response("not found", { status: 404 });
    }
    if (request.method !== "GET") {
      return json({ error: "method not allowed", status: 405 }, 405);
    }
    const extra: Record<string, string> =
      request.headers.accept === FOREM_V1_ACCEPT
        ? {}
        : { warning: '299 - "This endpoint is in beta (API V0)"' };
    const response = route(request);
    for (const [name, value] of Object.entries(extra)) {
      response.headers.set(name, value);
    }
    return response;
  }

  function route(request: RecordedRequest): Response {
    const path = request.path.replace(/\/$/, "");
    if (!path.startsWith("/api/")) return notFound();
    const parts = path.slice("/api/".length).split("/");
    const authorised = request.headers["api-key"] === apiKey;

    if (parts[0] === "users") {
      if (parts[1] === "me" && parts.length === 2) {
        if (!authorised) return unauthorized();
        return json(userObject(account) ?? { username: account, email: "" });
      }
      if (parts[1] === "by_username" && parts.length === 2) {
        const found = userObject(request.query.url ?? "");
        return found === null ? notFound() : json(found);
      }
      return notFound();
    }

    if (parts[0] === "organizations") {
      const slug = parts[1];
      if (slug === undefined) return notFound();
      const org = organizationObject(slug);
      if (parts.length === 2) return org === null ? notFound() : json(org);
      if (parts.length === 3 && parts[2] === "articles") {
        if (org === null) return notFound();
        return page(
          request,
          state.articles.filter(
            (a) =>
              a.published !== false &&
              a.organization !== undefined &&
              lower(a.organization) === lower(slug),
          ),
          false,
        );
      }
      return notFound();
    }

    if (parts[0] === "articles") {
      if (parts.length === 1) {
        const username = request.query.username;
        return page(
          request,
          state.articles.filter(
            (a) =>
              a.published !== false &&
              (username === undefined || lower(a.username) === lower(username)),
          ),
          false,
        );
      }
      if (parts[1] === "me") {
        if (!authorised) return unauthorized();
        const scope = parts[2] ?? "published";
        if (parts.length > 3) return notFound();
        const own = accountArticles();
        if (scope === "published") {
          return page(
            request,
            own.filter((a) => a.published !== false),
            true,
          );
        }
        if (scope === "unpublished") {
          return page(
            request,
            own.filter((a) => a.published === false),
            true,
          );
        }
        if (scope === "all") return page(request, own, true);
        return notFound();
      }
      if (parts.length === 2 && /^[0-9]+$/.test(parts[1] as string)) {
        const id = Number(parts[1]);
        const found = state.articles.find((a) => a.id === id);
        return found && found.published !== false
          ? json(singleObject(found))
          : notFound();
      }
      if (parts.length === 3) {
        const found = state.articles.find(
          (a) =>
            lower(a.username) === lower(parts[1] as string) &&
            slugOf(a) === parts[2],
        );
        return found && found.published !== false
          ? json(singleObject(found))
          : notFound();
      }
    }
    return notFound();
  }

  const fake: FakeDev = {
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
          body: JSON.stringify({ error: "Rate limit reached", status: 429 }),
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
 * Two users (`ben`, the key's account, and `ada`), one organization
 * (`acme`) and five articles: three of `ben` (one under `acme`, one an
 * unpublished draft), one of `ada` under `acme`, and one of `ada`.
 */
export function sampleState(): {
  users: FakeUser[];
  organizations: FakeOrganization[];
  articles: FakeArticle[];
} {
  return {
    users: [
      { username: "ben", name: "Ben Hall" },
      { username: "ada", name: "Ada Lovelace" },
    ],
    organizations: [{ slug: "acme", name: "Acme Inc" }],
    articles: [
      {
        id: 101,
        username: "ben",
        title: "First post",
        slug: "first-post-1a2b",
        published_at: "2026-01-01T10:00:00Z",
        tags: ["javascript", "webdev"],
      },
      {
        id: 102,
        username: "ben",
        organization: "acme",
        title: "Second post",
        slug: "second-post-3c4d",
        published_at: "2026-01-02T10:00:00Z",
        edited_at: "2026-01-03T10:00:00Z",
        tags: ["devops"],
      },
      {
        id: 103,
        username: "ben",
        title: "A draft",
        slug: "a-draft-5e6f",
        published: false,
        published_at: "2026-01-04T10:00:00Z",
      },
      {
        id: 201,
        username: "ada",
        organization: "acme",
        title: "Engines",
        slug: "engines-7a8b",
        published_at: "2026-01-05T10:00:00Z",
        tags: [],
      },
      {
        id: 202,
        username: "ada",
        title: "Notes",
        slug: "notes-9c0d",
        published_at: "2026-01-06T10:00:00Z",
        tags: ["history"],
      },
    ],
  };
}
