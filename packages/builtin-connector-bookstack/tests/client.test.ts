import assert from "node:assert/strict";
import test from "node:test";
import {
  createBookstackClient,
  isNotFound,
  type BookstackClient,
  type CreateBookstackClientInput,
} from "../src/client";
import { BookstackError, type BookstackErrorCode } from "../src/errors";
import {
  BOOKSTACK_USER_AGENT,
  MAX_REQUESTS,
  MAX_RETRY_DELAY_MS,
  MIN_REQUEST_GAP_MS,
  RETRY_DELAY_MS,
} from "../src/limits";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
  type FakeBookstack,
  type FakeBookstackOptions,
  type FakeFault,
} from "./helpers/fake-bookstack";

const SITE = "https://docs.example";
const TOKEN_ID = DEFAULT_TOKEN_ID;
const TOKEN_SECRET = DEFAULT_TOKEN_SECRET;
const AUTHORIZATION = `Token ${TOKEN_ID}:${TOKEN_SECRET}`;

type Harness = {
  fake: FakeBookstack;
  client: BookstackClient;
  sleeps: number[];
  clock: { t: number };
};

function harness(
  options: {
    fake?: Partial<FakeBookstackOptions>;
    siteBase?: string;
    tokenId?: string;
    tokenSecret?: string;
    fetch?: typeof fetch;
    maxResponseBytes?: number;
    requestTimeoutMs?: number;
    signal?: AbortSignal;
    limits?: CreateBookstackClientInput["limits"];
  } = {},
): Harness {
  const siteBase = options.siteBase ?? SITE;
  const fake = createFakeBookstack({
    siteBase,
    ...sampleState(),
    ...options.fake,
  });
  const sleeps: number[] = [];
  const clock = { t: 1_000_000 };
  const client = createBookstackClient({
    fetch: options.fetch ?? fake.fetch,
    siteBase,
    tokenId: options.tokenId ?? TOKEN_ID,
    tokenSecret: options.tokenSecret ?? TOKEN_SECRET,
    now: () => clock.t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      clock.t += ms;
    },
    maxResponseBytes: options.maxResponseBytes,
    requestTimeoutMs: options.requestTimeoutMs,
    signal: options.signal,
    limits: options.limits,
  });
  return { fake, client, sleeps, clock };
}

async function errorOf(promise: Promise<unknown>): Promise<BookstackError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error;
  }
  assert.fail("expected a BookstackError");
}

async function codeOf(promise: Promise<unknown>): Promise<BookstackErrorCode> {
  return (await errorOf(promise)).code;
}

test("a request is a GET to the slash-less API route with the fixed headers", async () => {
  const { fake, client } = harness();
  const res = await client.getJson("pages", {
    count: 500,
    offset: 0,
    sort: "+id",
  });
  assert.ok(!isNotFound(res));
  assert.equal(fake.requests.length, 1);
  const request = fake.requests[0]!;
  assert.equal(request.method, "GET");
  assert.equal(request.url, `${SITE}/api/pages?count=500&offset=0&sort=%2Bid`);
  assert.equal(request.path, "/api/pages");
  assert.ok(!request.path.endsWith("/"));
  assert.equal(request.query.sort, "+id");
  assert.equal(request.headers.accept, "application/json");
  assert.equal(request.headers["user-agent"], BOOKSTACK_USER_AGENT);
  assert.equal(request.headers.authorization, AUTHORIZATION);
  assert.equal(request.headers["accept-version"], undefined);
  assert.equal(request.redirect, "manual");
  assert.deepEqual(Object.keys(request.headers).sort(), [
    "accept",
    "authorization",
    "user-agent",
  ]);
  assert.deepEqual(request.initKeys.sort(), [
    "headers",
    "method",
    "redirect",
    "signal",
  ]);
  const body = (res as { body: { data: unknown[]; total: number } }).body;
  assert.equal(body.data.length, 4 + 1);
  assert.equal(body.total, 5);
});

test("the token is in the Authorization header only, never in the URL", async () => {
  const { fake, client } = harness();
  await client.getJson("books", { count: 1 });
  await client.getJson("pages/100");
  for (const request of fake.requests) {
    assert.ok(!request.url.includes(TOKEN_ID));
    assert.ok(!request.url.includes(TOKEN_SECRET));
    assert.equal(request.headers.authorization, AUTHORIZATION);
    assert.ok(
      Object.entries(request.headers).every(
        ([name, value]) =>
          name === "authorization" ||
          (!value.includes(TOKEN_ID) && !value.includes(TOKEN_SECRET)),
      ),
    );
  }
});

test("a request without params has no query string", async () => {
  const { fake, client } = harness();
  await client.getJson("books");
  assert.equal(fake.requests[0]!.url, `${SITE}/api/books`);
  assert.equal(fake.requests[0]!.search, "");
});

test("a subfolder site keeps its base path before /api", async () => {
  const siteBase = "https://docs.example/wiki";
  const { fake, client } = harness({ siteBase });
  const res = await client.getJson("pages/100");
  assert.ok(!isNotFound(res));
  assert.equal(fake.requests[0]!.url, `${siteBase}/api/pages/100`);
});

test("filter parameter names and values are percent-encoded", async () => {
  const { fake, client } = harness();
  await client.getJson("pages", {
    "filter[book_id]": 1,
    "filter[name:like]": "100%_a b\\'\"&=#",
  });
  const request = fake.requests[0]!;
  assert.ok(request.search.includes("filter%5Bbook_id%5D=1"));
  assert.ok(request.search.includes("filter%5Bname%3Alike%5D="));
  assert.ok(!request.search.includes(" "));
  assert.ok(!/[[\]'"\\#]/.test(request.search));
  assert.equal(request.query["filter[book_id]"], "1");
  assert.equal(request.query["filter[name:like]"], "100%_a b\\'\"&=#");
  assert.deepEqual(Object.keys(request.queryAll).sort(), [
    "filter[book_id]",
    "filter[name:like]",
  ]);
});

test("a route or parameter name outside the allowed shapes is CONFIG_INVALID and sends nothing", async () => {
  const { fake, client } = harness();
  for (const route of [
    "",
    "books/",
    "/books",
    "books/../pages",
    "pages/abc",
    "pages/0",
    "pages/1/2",
    "Books",
    "books?x=1",
    "pages/%2e%2e",
    "https://evil.example/api/books",
  ]) {
    assert.equal(await codeOf(client.getJson(route)), "CONFIG_INVALID", route);
  }
  for (const name of [
    "",
    "a b",
    "a&b",
    "a=b",
    "filter[x",
    "filter[a]b",
    "1a",
  ]) {
    assert.equal(
      await codeOf(client.getJson("books", { [name]: 1 })),
      "CONFIG_INVALID",
      name,
    );
  }
  assert.equal(
    await codeOf(client.getJson("books", { count: Number.NaN })),
    "CONFIG_INVALID",
  );
  assert.equal(
    await codeOf(client.getJson("books", { count: Infinity })),
    "CONFIG_INVALID",
  );
  assert.equal(fake.requests.length, 0);
});

test("a token id or secret that is empty, too long or not header-safe is BAD_CREDENTIALS and sends nothing", async () => {
  const bad: [string, string][] = [
    ["", TOKEN_SECRET],
    [TOKEN_ID, ""],
    ["a".repeat(257), TOKEN_SECRET],
    [TOKEN_ID, "a".repeat(257)],
    ["a:b", TOKEN_SECRET],
    ["a b", TOKEN_SECRET],
    [TOKEN_ID, "x\r\nInjected: 1"],
    [TOKEN_ID, "straße"],
  ];
  for (const [tokenId, tokenSecret] of bad) {
    const { fake, client } = harness({ tokenId, tokenSecret });
    assert.equal(await codeOf(client.getJson("books")), "BAD_CREDENTIALS");
    assert.equal(fake.requests.length, 0);
  }
});

test("a site base that is not valid is SITE_URL_INVALID at creation", () => {
  assert.throws(
    () =>
      createBookstackClient({
        fetch: globalThis.fetch,
        siteBase: "http://docs.example",
        tokenId: TOKEN_ID,
        tokenSecret: TOKEN_SECRET,
      }),
    (e: unknown) =>
      e instanceof BookstackError && e.code === "SITE_URL_INVALID",
  );
});

test("a 404 on an item route is a NotFound result, not an error", async () => {
  const { client } = harness();
  const res = await client.getJson("pages/99999");
  assert.ok(isNotFound(res));
  assert.ok(!isNotFound({ body: {} }));
  assert.ok(!isNotFound(null));
});

test("a 429 with Retry-After seconds is retried after that wait, then succeeds", async () => {
  const { fake, client, sleeps, clock } = harness();
  clock.t += MIN_REQUEST_GAP_MS;
  fake.rateLimitNext(2);
  const res = await client.getJson("books", { count: 1 });
  assert.ok(!isNotFound(res));
  assert.deepEqual(sleeps, [2000]);
  assert.equal(client.requestCount(), 2);
  assert.equal(fake.requests.length, 2);
});

test("a 429 without Retry-After waits the fixed retry delay", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNextWithoutRetryAfter();
  const res = await client.getJson("books");
  assert.ok(!isNotFound(res));
  assert.deepEqual(sleeps, [RETRY_DELAY_MS]);
  assert.equal(RETRY_DELAY_MS, 10_000);
  assert.equal(client.requestCount(), 2);
});

test("an unusable Retry-After falls back to the fixed retry delay", async () => {
  for (const value of ["soon", "-5", "1.5", ""]) {
    const { fake, client, sleeps } = harness();
    fake.failNext({ status: 429, headers: { "retry-after": value } });
    await client.getJson("books");
    assert.deepEqual(sleeps, [RETRY_DELAY_MS], value);
  }
});

test("Retry-After as an HTTP date is honoured relative to the clock", async () => {
  const { fake, client, sleeps, clock } = harness();
  fake.failNext({
    status: 429,
    headers: { "retry-after": new Date(clock.t + 3_000).toUTCString() },
  });
  await client.getJson("books");
  assert.deepEqual(sleeps, [3000]);
});

test("Retry-After is capped at the maximum retry delay", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNext(100_000);
  await client.getJson("books");
  assert.deepEqual(sleeps, [MAX_RETRY_DELAY_MS]);
});

test("a digits-only Retry-After of any length is honoured up to the cap", async () => {
  for (const value of ["99999999999", "9".repeat(400)]) {
    const { fake, client, sleeps } = harness();
    fake.failNext({ status: 429, headers: { "retry-after": value } });
    await client.getJson("books");
    assert.deepEqual(sleeps, [MAX_RETRY_DELAY_MS], value.slice(0, 12));
  }
});

test("a persistent 429 is RATE_LIMITED after the retries", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNextWithoutRetryAfter(10);
  assert.equal(await codeOf(client.getJson("pages")), "RATE_LIMITED");
  // The first try and two retries, each retry after the fixed delay.
  assert.equal(client.requestCount(), 3);
  assert.equal(fake.requests.length, 3);
  assert.deepEqual(sleeps, [RETRY_DELAY_MS, RETRY_DELAY_MS]);
});

test("a 5xx is retried and recovers; a persistent 5xx is BAD_RESPONSE", async () => {
  const a = harness();
  a.fake.failNext({ status: 503 });
  const res = await a.client.getJson("books");
  assert.ok(!isNotFound(res));
  assert.equal(a.client.requestCount(), 2);

  const b = harness();
  b.fake.failNext({ status: 500 }, 10);
  assert.equal(await codeOf(b.client.getJson("books")), "BAD_RESPONSE");
  assert.equal(b.client.requestCount(), 3);
});

test("a network failure is retried and recovers; a persistent one is SITE_UNREACHABLE", async () => {
  const a = harness();
  a.fake.failNext({ networkError: true });
  const res = await a.client.getJson("books");
  assert.ok(!isNotFound(res));
  assert.equal(a.client.requestCount(), 2);

  const b = harness();
  b.fake.failNext({ networkError: true }, 10);
  assert.equal(await codeOf(b.client.getJson("books")), "SITE_UNREACHABLE");
  assert.equal(b.client.requestCount(), 3);
});

test("a request that never answers times out as SITE_UNREACHABLE", async () => {
  const { fake, client } = harness({ requestTimeoutMs: 10 });
  fake.failNext({ hang: true }, 10);
  assert.equal(await codeOf(client.getJson("books")), "SITE_UNREACHABLE");
  assert.equal(client.requestCount(), 3);
});

test("an aborted signal is SITE_UNREACHABLE and sends nothing", async () => {
  const controller = new AbortController();
  controller.abort();
  const { fake, client } = harness({ signal: controller.signal });
  assert.equal(await codeOf(client.getJson("books")), "SITE_UNREACHABLE");
  assert.equal(fake.requests.length, 0);
});

test("the real wait returns at once when the signal is already aborted", async () => {
  const controller = new AbortController();
  // The 429 body is cancelled while the client discards it: that cancel aborts
  // the signal, so the retry wait starts with the signal already aborted.
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream({
        cancel() {
          controller.abort();
        },
      }),
      { status: 429, headers: { "retry-after": "2" } },
    )) as unknown as typeof fetch;
  const client = createBookstackClient({
    fetch: fetchImpl,
    siteBase: SITE,
    tokenId: TOKEN_ID,
    tokenSecret: TOKEN_SECRET,
    signal: controller.signal,
  });
  const started = Date.now();
  assert.equal(await codeOf(client.getJson("books")), "SITE_UNREACHABLE");
  assert.ok(Date.now() - started < 1_000, "must not sleep the Retry-After");
  assert.equal(client.requestCount(), 1);
});

test("the request after the cap throws TOO_LARGE and is never sent", async () => {
  const { fake, client } = harness({ limits: { maxRequests: 2 } });
  await client.getJson("books");
  await client.getJson("chapters");
  assert.equal(await codeOf(client.getJson("pages")), "TOO_LARGE");
  assert.equal(client.requestCount(), 2);
  assert.equal(fake.requests.length, 2);
});

test("retries count against the cap", async () => {
  const { fake, client } = harness({ limits: { maxRequests: 2 } });
  fake.failNext({ status: 500 }, 10);
  assert.equal(await codeOf(client.getJson("books")), "TOO_LARGE");
  assert.equal(fake.requests.length, 2);
});

test("the production request cap is the default limit", async () => {
  const { fake, client } = harness();
  for (let i = 0; i < MAX_REQUESTS; i += 1) {
    assert.ok(!isNotFound(await client.getJson("books")));
  }
  assert.equal(client.requestCount(), MAX_REQUESTS);
  assert.equal(await codeOf(client.getJson("books")), "TOO_LARGE");
  assert.equal(fake.requests.length, MAX_REQUESTS);
});

test("a body over maxResponseBytes is TOO_LARGE, however it is sent", async () => {
  const a = harness({ maxResponseBytes: 100 });
  a.fake.failNext({ status: 200, body: "x".repeat(5_000) });
  assert.equal(await codeOf(a.client.getJson("pages")), "TOO_LARGE");

  // Declared up front.
  const b = harness({ maxResponseBytes: 100 });
  b.fake.failNext({
    status: 200,
    headers: { "content-length": "5000" },
    body: "x".repeat(10),
  });
  assert.equal(await codeOf(b.client.getJson("pages")), "TOO_LARGE");

  // Streamed with no declared length: the read stops at the cap.
  let pulled = 0;
  const streaming = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(60));
        if (pulled > 1_000) controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
  const c = harness({ maxResponseBytes: 100, fetch: streaming });
  assert.equal(await codeOf(c.client.getJson("pages")), "TOO_LARGE");
  assert.ok(pulled < 100, `read ${pulled} chunks`);
});

test("a body exactly at the cap is read", async () => {
  const body = JSON.stringify({ a: "x".repeat(20) });
  const { fake, client } = harness({ maxResponseBytes: body.length });
  fake.failNext({ status: 200, body });
  const res = await client.getJson("books");
  assert.ok(!isNotFound(res));
  assert.deepEqual(res.body, { a: "x".repeat(20) });
});

test("a 3xx is BLOCKED_ENDPOINT, never followed, and the token never reaches the target", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const { fake, client } = harness();
    fake.redirectNext("https://evil.example/steal", 5, status);
    assert.equal(await codeOf(client.getJson("pages")), "BLOCKED_ENDPOINT");
    // Not retried, not followed.
    assert.equal(fake.requests.length, 1, String(status));
    assert.ok(fake.requests.every((r) => r.host === "docs.example"));
  }
});

test("a redirect to the same host is refused too", async () => {
  const { fake, client } = harness();
  fake.redirectNext(`${SITE}/login`, 1, 302);
  assert.equal(await codeOf(client.getJson("books")), "BLOCKED_ENDPOINT");
  assert.equal(fake.requests.length, 1);
});

test("an opaque redirect response is BLOCKED_ENDPOINT", async () => {
  const opaque = (async () => {
    const response = new Response(null, { status: 200 });
    Object.defineProperty(response, "type", { value: "opaqueredirect" });
    return response;
  }) as typeof fetch;
  const { client } = harness({ fetch: opaque });
  assert.equal(await codeOf(client.getJson("books")), "BLOCKED_ENDPOINT");
});

test("a trailing-slash URL would be redirected by the site and must be refused, not followed", async () => {
  // A client that added a trailing slash would get the real 301 back; it must
  // stop there even though the Location is on the same host.
  const fake = createFakeBookstack({ siteBase: SITE, ...sampleState() });
  const addSlash = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    url.pathname = `${url.pathname}/`;
    return fake.fetch(url.toString(), init);
  }) as typeof fetch;
  const { client } = harness({ fetch: addSlash });
  assert.equal(await codeOf(client.getJson("books")), "BLOCKED_ENDPOINT");
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0]!.path, "/api/books/");
});

test("error mapping", async () => {
  const cases: [string, FakeFault, string, BookstackErrorCode][] = [
    [
      "401 json",
      {
        status: 401,
        body: '{"error":{"code":401,"message":"Incorrect token provided"}}',
      },
      "books",
      "BAD_CREDENTIALS",
    ],
    ["401 empty", { status: 401, body: "" }, "books", "BAD_CREDENTIALS"],
    [
      "401 html",
      { status: 401, body: "<html>x</html>" },
      "pages",
      "BAD_CREDENTIALS",
    ],
    [
      "403 json",
      {
        status: 403,
        body: '{"error":{"code":403,"message":"The owner of the used API token does not have permission to make API calls"}}',
      },
      "books",
      "NO_API_ACCESS",
    ],
    ["403 empty", { status: 403, body: "" }, "pages", "NO_API_ACCESS"],
    [
      "403 html",
      { status: 403, body: "<html>blocked</html>" },
      "books",
      "NO_API_ACCESS",
    ],
    [
      "404 on the probe route",
      { status: 404, body: "" },
      "books",
      "NOT_A_BOOKSTACK_SITE",
    ],
    [
      "404 html on the probe route",
      { status: 404, body: "<html>Not found</html>" },
      "books",
      "NOT_A_BOOKSTACK_SITE",
    ],
    [
      "200 html",
      { status: 200, body: "<html>not json</html>" },
      "pages",
      "NOT_A_BOOKSTACK_SITE",
    ],
    ["200 empty", { status: 200, body: "" }, "books", "NOT_A_BOOKSTACK_SITE"],
    [
      "200 truncated json",
      { status: 200, body: '{"data":[' },
      "books",
      "NOT_A_BOOKSTACK_SITE",
    ],
    ["400", { status: 400, body: '{"error":{}}' }, "pages", "BAD_RESPONSE"],
    ["405", { status: 405, body: "" }, "pages", "BAD_RESPONSE"],
    ["410", { status: 410, body: "" }, "pages", "BAD_RESPONSE"],
    ["422", { status: 422, body: "" }, "pages", "BAD_RESPONSE"],
    ["204", { status: 204 }, "pages", "BAD_RESPONSE"],
  ];
  for (const [label, fault, route, expected] of cases) {
    const { fake, client } = harness();
    fake.failNext(fault);
    assert.equal(await codeOf(client.getJson(route)), expected, label);
  }
});

test("a wrong token against the fake is BAD_CREDENTIALS; a user without API access is NO_API_ACCESS", async () => {
  const wrongSecret = harness({
    tokenSecret: "ffffffffffffffffffffffffffffffff",
  });
  assert.equal(
    await codeOf(wrongSecret.client.getJson("books")),
    "BAD_CREDENTIALS",
  );
  const wrongId = harness({ tokenId: "ffffffffffffffffffffffffffffffff" });
  assert.equal(
    await codeOf(wrongId.client.getJson("books")),
    "BAD_CREDENTIALS",
  );
  const noAccess = harness({ fake: { apiAccess: false } });
  assert.equal(await codeOf(noAccess.client.getJson("books")), "NO_API_ACCESS");
});

test("a 401 or 403 is final: not retried", async () => {
  const a = harness();
  a.fake.failNext({ status: 401 }, 10);
  await codeOf(a.client.getJson("books"));
  assert.equal(a.fake.requests.length, 1);
  const b = harness();
  b.fake.failNext({ status: 403 }, 10);
  await codeOf(b.client.getJson("books"));
  assert.equal(b.fake.requests.length, 1);
});

test("a site that is not BookStack is NOT_A_BOOKSTACK_SITE", async () => {
  const html = harness({ fake: { notBookstack: "html" } });
  assert.equal(
    await codeOf(html.client.getJson("books")),
    "NOT_A_BOOKSTACK_SITE",
  );
  const missing = harness({ fake: { notBookstack: "not-found" } });
  assert.equal(
    await codeOf(missing.client.getJson("books")),
    "NOT_A_BOOKSTACK_SITE",
  );
});

test("a 404 on a list route other than the probe is a NotFound result for the caller to judge", async () => {
  const { fake, client } = harness();
  fake.failNext({ status: 404, body: "" });
  assert.ok(isNotFound(await client.getJson("pages")));
});

test("requests are spaced by the minimum gap, measured with the injected clock", async () => {
  const { client, sleeps, clock } = harness();
  await client.getJson("books");
  assert.deepEqual(sleeps, []);
  await client.getJson("chapters");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS]);
  assert.equal(MIN_REQUEST_GAP_MS, 400);
  clock.t += 10_000;
  await client.getJson("pages");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS]);
  clock.t += 100;
  await client.getJson("books");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS, MIN_REQUEST_GAP_MS - 100]);
});

test("the token only ever goes to the site origin, in the header, and never into an error, log or result", async () => {
  const logged: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map((m) => console[m]);
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  }
  const outputs: string[] = [];
  const allRequests: FakeBookstack["requests"] = [];
  try {
    const ok = harness();
    outputs.push(
      JSON.stringify(await ok.client.getJson("books", { count: 2 })),
    );
    outputs.push(JSON.stringify(await ok.client.getJson("pages/100")));
    allRequests.push(...ok.fake.requests);

    const faults: FakeFault[] = [
      { status: 500 },
      { status: 429 },
      { status: 401, body: `{"error":{"message":"${TOKEN_SECRET}"}}` },
      { status: 403, body: `bad ${TOKEN_ID}:${TOKEN_SECRET}` },
      {
        status: 302,
        headers: { location: `https://evil.example/?t=${TOKEN_SECRET}` },
      },
      { status: 200, body: `<html>${TOKEN_ID}` },
      { status: 400, body: `bad ${TOKEN_SECRET}` },
      { networkError: true },
    ];
    for (const fault of faults) {
      const { fake, client } = harness();
      fake.failNext(fault, 10);
      const error = await errorOf(client.getJson("books"));
      assert.equal(error.cause, undefined);
      outputs.push(
        error.message,
        error.name,
        String(error.stack).split("\n")[0] as string,
        JSON.stringify({ ...error }),
      );
      allRequests.push(...fake.requests);
    }
  } finally {
    methods.forEach((m, i) => {
      console[m] = saved[i] as never;
    });
  }
  assert.deepEqual(logged, []);
  assert.ok(allRequests.length > 10);
  for (const request of allRequests) {
    assert.equal(request.host, "docs.example");
    assert.ok(request.url.startsWith(`${SITE}/api/`));
    assert.ok(!request.url.includes(TOKEN_ID));
    assert.ok(!request.url.includes(TOKEN_SECRET));
    assert.equal(request.headers.authorization, AUTHORIZATION);
  }
  for (const text of outputs) {
    assert.ok(!text.includes(TOKEN_ID), text);
    assert.ok(!text.includes(TOKEN_SECRET), text);
  }
});

test("an underlying fetch error never reaches the thrown error", async () => {
  const leaky = (async (input: RequestInfo | URL) => {
    throw new TypeError(`fetch failed for ${String(input)}`, {
      cause: new Error(`secret ${TOKEN_SECRET}`),
    });
  }) as typeof fetch;
  const { client } = harness({ fetch: leaky });
  const error = await errorOf(client.getJson("books"));
  assert.equal(error.code, "SITE_UNREACHABLE");
  assert.equal(error.cause, undefined);
  assert.ok(!error.message.includes(TOKEN_SECRET));
  assert.ok(!error.message.includes("docs.example"));
  assert.ok(!/\d/.test(error.message));
});

test("the client never touches the global fetch", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("global fetch used");
  }) as typeof fetch;
  try {
    const { client } = harness();
    await client.getJson("books");
  } finally {
    globalThis.fetch = original;
  }
});

test("requestCount counts every request, retries included", async () => {
  const { fake, client } = harness();
  assert.equal(client.requestCount(), 0);
  await client.getJson("books");
  assert.equal(client.requestCount(), 1);
  fake.failNext({ status: 502 });
  await client.getJson("pages");
  assert.equal(client.requestCount(), 3);
});

test("the host's endpoint-policy refusal is BLOCKED_ENDPOINT, final, and carries nothing of it", async () => {
  for (const make of [
    () =>
      Object.assign(
        new Error(`blocked https://evil.example/?t=${TOKEN_SECRET}`),
        { name: "EndpointPolicyError", code: "ENDPOINT_NOT_ALLOWED" },
      ),
    () =>
      new TypeError("fetch failed", {
        cause: { code: "ENDPOINT_NOT_ALLOWED" },
      }),
  ]) {
    let calls = 0;
    const { client } = harness({
      fetch: (async () => {
        calls += 1;
        throw make();
      }) as typeof fetch,
    });
    try {
      await client.getJson("books");
      assert.fail("expected a BookstackError");
    } catch (error) {
      assert.ok(error instanceof BookstackError);
      assert.equal(error.code, "BLOCKED_ENDPOINT");
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes("evil"));
      assert.ok(!error.message.includes(TOKEN_SECRET));
    }
    // A refusal is a decision, not a hiccup: it is never retried.
    assert.equal(calls, 1);
  }
});

test("another network failure is still retried and then SITE_UNREACHABLE", async () => {
  let calls = 0;
  const { client } = harness({
    fetch: (async () => {
      calls += 1;
      throw Object.assign(new Error("boom"), { code: "ECONNRESET" });
    }) as typeof fetch,
  });
  assert.equal(await codeOf(client.getJson("books")), "SITE_UNREACHABLE");
  assert.equal(calls, 3);
});
