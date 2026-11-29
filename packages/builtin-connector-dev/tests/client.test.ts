import assert from "node:assert/strict";
import test from "node:test";
import { createDevClient, type DevClient } from "../src/client";
import { DevError, type DevErrorCode } from "../src/errors";
import {
  DEV_USER_AGENT,
  MAX_REQUESTS,
  MAX_RETRY_DELAY_MS,
  MIN_REQUEST_GAP_MS,
  RETRY_DELAY_MS,
} from "../src/limits";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  FOREM_V1_ACCEPT,
  sampleState,
  type FakeDev,
  type FakeFault,
} from "./helpers/fake-dev";

const API_KEY = DEFAULT_API_KEY;

type Harness = {
  fake: FakeDev;
  client: DevClient;
  sleeps: number[];
  clock: { t: number };
};

function harness(
  options: {
    apiKey?: string | null;
    fetch?: typeof fetch;
    maxResponseBytes?: number;
    requestTimeoutMs?: number;
    signal?: AbortSignal;
    limits?: Parameters<typeof createDevClient>[0]["limits"];
    fakeApiKey?: string;
  } = {},
): Harness {
  const fake = createFakeDev({
    ...sampleState(),
    apiKey: options.fakeApiKey,
  });
  const sleeps: number[] = [];
  const clock = { t: 1_000_000 };
  const apiKey = options.apiKey === undefined ? undefined : options.apiKey;
  const client = createDevClient({
    fetch: options.fetch ?? fake.fetch,
    ...(apiKey === null || apiKey === undefined ? {} : { apiKey }),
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

async function errorOf(promise: Promise<unknown>): Promise<DevError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof DevError, String(error));
    return error;
  }
  assert.fail("expected a DevError");
}

async function codeOf(promise: Promise<unknown>): Promise<DevErrorCode> {
  return (await errorOf(promise)).code;
}

test("a request is a GET to the slash-less API route with the fixed headers and no key", async () => {
  const { fake, client } = harness();
  const res = await client.getJson("articles", {
    username: "ben",
    per_page: 1000,
    page: 1,
  });
  assert.equal(res.status, 200);
  assert.equal(fake.requests.length, 1);
  const request = fake.requests[0]!;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://dev.to/api/articles?username=ben&per_page=1000&page=1",
  );
  assert.equal(request.path, "/api/articles");
  assert.ok(!request.path.endsWith("/"));
  assert.equal(request.headers.accept, FOREM_V1_ACCEPT);
  assert.equal(request.headers.accept, "application/vnd.forem.api-v1+json");
  assert.equal(request.headers["user-agent"], DEV_USER_AGENT);
  assert.equal(
    DEV_USER_AGENT,
    "SourceWeft-DevConnector/1.0 (+https://sourceweft.com)",
  );
  assert.equal(request.redirect, "manual");
  assert.deepEqual(Object.keys(request.headers).sort(), [
    "accept",
    "user-agent",
  ]);
  assert.deepEqual(request.initKeys.sort(), [
    "headers",
    "method",
    "redirect",
    "signal",
  ]);
  assert.ok(Array.isArray(res.body));
  assert.equal((res.body as unknown[]).length, 2);
});

test("the key is sent in the api-key header only, never in the URL or another header", async () => {
  const { fake, client } = harness({ apiKey: API_KEY });
  await client.getJson("articles/me/published", { per_page: 10 });
  await client.getJson("users/me");
  for (const request of fake.requests) {
    assert.equal(request.headers["api-key"], API_KEY);
    assert.ok(!request.url.includes(API_KEY));
    assert.equal(request.headers.authorization, undefined);
    assert.deepEqual(Object.keys(request.headers).sort(), [
      "accept",
      "api-key",
      "user-agent",
    ]);
    assert.ok(
      Object.entries(request.headers).every(
        ([name, value]) => name === "api-key" || !value.includes(API_KEY),
      ),
    );
  }
});

test("every supported route shape is requested as /api/<path> with no trailing slash", async () => {
  const { fake, client } = harness({ apiKey: API_KEY });
  const paths = [
    "articles",
    "articles/101",
    "articles/4294967295",
    "articles/ben/first-post-1a2b",
    "articles/Ben_1/Some-Slug_2",
    "articles/me",
    "articles/me/published",
    "articles/me/unpublished",
    "articles/me/all",
    "organizations/acme",
    "organizations/acme/articles",
    "organizations/Acme_Org/articles",
    "users/by_username",
    "users/me",
  ];
  for (const path of paths) await client.getJson(path);
  assert.deepEqual(
    fake.requests.map((r) => r.url),
    paths.map((p) => `https://dev.to/api/${p}`),
  );
});

test("a request without params has no query string", async () => {
  const { fake, client } = harness();
  await client.getJson("articles");
  assert.equal(fake.requests[0]!.url, "https://dev.to/api/articles");
  assert.equal(fake.requests[0]!.search, "");
});

test("query names and values are percent-encoded", async () => {
  const { fake, client } = harness();
  await client.getJson("users/by_username", { url: "a b&c=d#e'\"%é" });
  const request = fake.requests[0]!;
  assert.ok(!request.search.includes(" "));
  assert.ok(!/[#'"&=].*[#'"]/.test(request.search.replace("url=", "")));
  assert.equal(request.query.url, "a b&c=d#e'\"%é");
  assert.deepEqual(Object.keys(request.queryAll), ["url"]);
});

test("a path segment or parameter outside the allowed shapes is CONFIG_INVALID and sends nothing", async () => {
  const { fake, client } = harness();
  for (const path of [
    "",
    "articles/",
    "/articles",
    "articles//1",
    "articles/..",
    "articles/../users/me",
    "articles/ben/..",
    "articles/ben/a/b",
    "articles/ben/",
    "articles/ben/a b",
    "articles/ben/a%2fb",
    "articles/ben/my.post",
    "articles/ben/" + "a".repeat(101),
    "articles/" + "a".repeat(31) + "/slug",
    "articles/bad-name/slug",
    "articles/0",
    "articles/012",
    "articles/12345678901",
    "articles/abc",
    "articles/1.5",
    "articles/-1",
    "articles/me/draft",
    "articles/me/published/x",
    "organizations",
    "organizations/",
    "organizations//articles",
    "organizations/ac-me",
    "organizations/" + "a".repeat(31),
    "organizations/acme/articles/1",
    "organizations/acme/people",
    "organizations/a b/articles",
    "organizations/../articles",
    "users",
    "users/by_username/x",
    "users/ben",
    "tags",
    "readinglist",
    "Articles",
    "https://evil.example/api/articles",
    "articles?x=1",
    "articles#x",
  ]) {
    assert.equal(await codeOf(client.getJson(path)), "CONFIG_INVALID", path);
  }
  for (const name of ["", "a b", "a&b", "a=b", "Per_Page", "1a", "page[x]"]) {
    assert.equal(
      await codeOf(client.getJson("articles", { [name]: 1 })),
      "CONFIG_INVALID",
      name,
    );
  }
  assert.equal(
    await codeOf(client.getJson("articles", { page: Number.NaN })),
    "CONFIG_INVALID",
  );
  assert.equal(
    await codeOf(client.getJson("articles", { page: Infinity })),
    "CONFIG_INVALID",
  );
  assert.equal(
    await codeOf(
      client.getJson("articles", { page: true } as unknown as Record<
        string,
        string
      >),
    ),
    "CONFIG_INVALID",
  );
  assert.equal(fake.requests.length, 0);
});

test("a key that is empty, too long or not header-safe is BAD_CREDENTIALS and sends nothing", async () => {
  for (const apiKey of [
    "",
    "a".repeat(257),
    "a b",
    "x\r\nInjected: 1",
    "straße",
  ]) {
    const { fake, client } = harness({ apiKey });
    assert.equal(
      await codeOf(client.getJson("users/me")),
      "BAD_CREDENTIALS",
      JSON.stringify(apiKey),
    );
    assert.equal(fake.requests.length, 0);
  }
});

test("a 404 is returned to the caller as a status, not thrown", async () => {
  const { client } = harness();
  const res = await client.getJson("articles/99999");
  assert.equal(res.status, 404);
  assert.equal(res.body, null);
  const gone = await client.getJson("organizations/none");
  assert.equal(gone.status, 404);
});

test("an unknown username is a normal 200 with an empty array", async () => {
  const { client } = harness();
  const res = await client.getJson("articles", { username: "nobody" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, []);
});

test("a 429 with Retry-After seconds is retried after that wait, then succeeds", async () => {
  const { fake, client, sleeps, clock } = harness();
  clock.t += MIN_REQUEST_GAP_MS;
  fake.rateLimitNext(2);
  const res = await client.getJson("articles", { username: "ben" });
  assert.equal(res.status, 200);
  assert.deepEqual(sleeps, [2000]);
  assert.equal(client.requestCount(), 2);
  assert.equal(fake.requests.length, 2);
});

test("a 429 without Retry-After waits the fixed retry delay", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNextWithoutRetryAfter();
  const res = await client.getJson("articles");
  assert.equal(res.status, 200);
  assert.deepEqual(sleeps, [RETRY_DELAY_MS]);
  assert.equal(RETRY_DELAY_MS, 10_000);
  assert.equal(client.requestCount(), 2);
});

test("an unusable Retry-After falls back to the fixed retry delay", async () => {
  for (const value of ["soon", "-5", "1.5", ""]) {
    const { fake, client, sleeps } = harness();
    fake.failNext({ status: 429, headers: { "retry-after": value } });
    await client.getJson("articles");
    assert.deepEqual(sleeps, [RETRY_DELAY_MS], value);
  }
});

test("Retry-After as an HTTP date is honoured relative to the clock", async () => {
  const { fake, client, sleeps, clock } = harness();
  fake.failNext({
    status: 429,
    headers: { "retry-after": new Date(clock.t + 3_000).toUTCString() },
  });
  await client.getJson("articles");
  assert.deepEqual(sleeps, [3000]);
});

test("Retry-After is capped at the maximum retry delay", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNext(100_000);
  await client.getJson("articles");
  assert.deepEqual(sleeps, [MAX_RETRY_DELAY_MS]);
  assert.equal(MAX_RETRY_DELAY_MS, 30_000);
});

test("a digits-only Retry-After of any length is honoured up to the cap", async () => {
  for (const value of ["99999999999", "9".repeat(400)]) {
    const { fake, client, sleeps } = harness();
    fake.failNext({ status: 429, headers: { "retry-after": value } });
    await client.getJson("articles");
    assert.deepEqual(sleeps, [MAX_RETRY_DELAY_MS], value.slice(0, 12));
  }
});

test("a persistent 429 is RATE_LIMITED after the retries", async () => {
  const { fake, client, sleeps } = harness();
  fake.rateLimitNextWithoutRetryAfter(10);
  assert.equal(await codeOf(client.getJson("articles")), "RATE_LIMITED");
  // The first try and two retries, each retry after the fixed delay.
  assert.equal(client.requestCount(), 3);
  assert.equal(fake.requests.length, 3);
  assert.deepEqual(sleeps, [RETRY_DELAY_MS, RETRY_DELAY_MS]);
});

test("a 5xx is retried and recovers; a persistent 5xx is BAD_RESPONSE", async () => {
  const a = harness();
  a.fake.failNext({ status: 503 });
  assert.equal((await a.client.getJson("articles")).status, 200);
  assert.equal(a.client.requestCount(), 2);

  const b = harness();
  b.fake.failNext({ status: 500 }, 10);
  assert.equal(await codeOf(b.client.getJson("articles")), "BAD_RESPONSE");
  assert.equal(b.client.requestCount(), 3);
});

test("a network failure is retried and recovers; a persistent one is SITE_UNREACHABLE", async () => {
  const a = harness();
  a.fake.failNext({ networkError: true });
  assert.equal((await a.client.getJson("articles")).status, 200);
  assert.equal(a.client.requestCount(), 2);

  const b = harness();
  b.fake.failNext({ networkError: true }, 10);
  assert.equal(await codeOf(b.client.getJson("articles")), "SITE_UNREACHABLE");
  assert.equal(b.client.requestCount(), 3);
});

test("a request that never answers times out as SITE_UNREACHABLE", async () => {
  const { fake, client } = harness({ requestTimeoutMs: 10 });
  fake.failNext({ hang: true }, 10);
  assert.equal(await codeOf(client.getJson("articles")), "SITE_UNREACHABLE");
  assert.equal(client.requestCount(), 3);
});

test("an aborted signal is SITE_UNREACHABLE and sends nothing", async () => {
  const controller = new AbortController();
  controller.abort();
  const { fake, client } = harness({ signal: controller.signal });
  assert.equal(await codeOf(client.getJson("articles")), "SITE_UNREACHABLE");
  assert.equal(fake.requests.length, 0);
});

test("the real wait returns at once when the signal is already aborted", async () => {
  const controller = new AbortController();
  // Cancelling the discarded 429 body aborts the signal, so the retry wait
  // starts with the signal already aborted.
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream({
        cancel() {
          controller.abort();
        },
      }),
      { status: 429, headers: { "retry-after": "2" } },
    )) as unknown as typeof fetch;
  const client = createDevClient({
    fetch: fetchImpl,
    signal: controller.signal,
  });
  const started = Date.now();
  assert.equal(await codeOf(client.getJson("articles")), "SITE_UNREACHABLE");
  assert.ok(Date.now() - started < 1_000, "must not sleep the Retry-After");
  assert.equal(client.requestCount(), 1);
});

test("the request after the cap throws TOO_LARGE and is never sent", async () => {
  const { fake, client } = harness({ limits: { maxRequests: 2 } });
  await client.getJson("articles");
  await client.getJson("articles/101");
  assert.equal(await codeOf(client.getJson("articles")), "TOO_LARGE");
  assert.equal(client.requestCount(), 2);
  assert.equal(fake.requests.length, 2);
});

test("retries count against the cap", async () => {
  const { fake, client } = harness({ limits: { maxRequests: 2 } });
  fake.failNext({ status: 500 }, 10);
  assert.equal(await codeOf(client.getJson("articles")), "TOO_LARGE");
  assert.equal(fake.requests.length, 2);
});

test("the production request cap is the default limit", async () => {
  const { fake, client } = harness();
  for (let i = 0; i < MAX_REQUESTS; i += 1) {
    assert.equal((await client.getJson("articles/101")).status, 200);
  }
  assert.equal(client.requestCount(), MAX_REQUESTS);
  assert.equal(MAX_REQUESTS, 2_000);
  assert.equal(await codeOf(client.getJson("articles/101")), "TOO_LARGE");
  assert.equal(fake.requests.length, MAX_REQUESTS);
});

test("a body over maxResponseBytes is TOO_LARGE, however it is sent", async () => {
  const a = harness({ maxResponseBytes: 100 });
  a.fake.failNext({ status: 200, body: "x".repeat(5_000) });
  assert.equal(await codeOf(a.client.getJson("articles")), "TOO_LARGE");

  // Declared up front.
  const b = harness({ maxResponseBytes: 100 });
  b.fake.failNext({
    status: 200,
    headers: { "content-length": "5000" },
    body: "x".repeat(10),
  });
  assert.equal(await codeOf(b.client.getJson("articles")), "TOO_LARGE");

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
  assert.equal(await codeOf(c.client.getJson("articles")), "TOO_LARGE");
  assert.ok(pulled < 100, `read ${pulled} chunks`);
});

test("the default response ceiling is 10 MiB", async () => {
  const { fake, client } = harness();
  fake.failNext({
    status: 200,
    headers: { "content-length": String(10_485_761) },
    body: "[]",
  });
  assert.equal(await codeOf(client.getJson("articles")), "TOO_LARGE");
});

test("a body exactly at the cap is read", async () => {
  const body = JSON.stringify({ a: "x".repeat(20) });
  const { fake, client } = harness({ maxResponseBytes: body.length });
  fake.failNext({ status: 200, body });
  const res = await client.getJson("articles");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { a: "x".repeat(20) });
});

test("a 3xx is BLOCKED_ENDPOINT, never followed, and the key never reaches the target", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const { fake, client } = harness({ apiKey: API_KEY });
    fake.redirectNext("https://evil.example/steal", 5, status);
    assert.equal(
      await codeOf(client.getJson("users/me")),
      "BLOCKED_ENDPOINT",
      String(status),
    );
    // Not retried, not followed.
    assert.equal(fake.requests.length, 1, String(status));
    assert.ok(fake.requests.every((r) => r.host === "dev.to"));
  }
});

test("a redirect to dev.to itself is refused too", async () => {
  const { fake, client } = harness();
  fake.redirectNext("https://dev.to/api/articles/", 1, 301);
  assert.equal(await codeOf(client.getJson("articles")), "BLOCKED_ENDPOINT");
  assert.equal(fake.requests.length, 1);
});

test("an opaque redirect response is BLOCKED_ENDPOINT", async () => {
  const opaque = (async () => {
    const response = new Response(null, { status: 200 });
    Object.defineProperty(response, "type", { value: "opaqueredirect" });
    return response;
  }) as typeof fetch;
  const { client } = harness({ fetch: opaque });
  assert.equal(await codeOf(client.getJson("articles")), "BLOCKED_ENDPOINT");
});

test("error mapping with a key", async () => {
  const cases: [string, FakeFault, string, DevErrorCode][] = [
    [
      "401 json",
      { status: 401, body: '{"error":"unauthorized","status":401}' },
      "users/me",
      "BAD_CREDENTIALS",
    ],
    ["401 empty", { status: 401, body: "" }, "users/me", "BAD_CREDENTIALS"],
    [
      "401 html",
      { status: 401, body: "<html>x</html>" },
      "articles/me",
      "BAD_CREDENTIALS",
    ],
    ["403 json", { status: 403, body: "{}" }, "users/me", "BAD_CREDENTIALS"],
    ["403 empty", { status: 403 }, "articles/me", "BAD_CREDENTIALS"],
  ];
  for (const [label, fault, path, expected] of cases) {
    const { fake, client } = harness({ apiKey: API_KEY });
    fake.failNext(fault);
    assert.equal(await codeOf(client.getJson(path)), expected, label);
  }
});

test("error mapping without a key: 401 and 403 are BAD_RESPONSE, not credentials", async () => {
  for (const status of [401, 403]) {
    const { fake, client } = harness();
    fake.failNext({ status, body: '{"error":"x"}' });
    assert.equal(
      await codeOf(client.getJson("articles")),
      "BAD_RESPONSE",
      String(status),
    );
  }
});

test("error mapping for every other status and body", async () => {
  const cases: [string, FakeFault, DevErrorCode][] = [
    [
      "200 html",
      { status: 200, body: "<html>not json</html>" },
      "BAD_RESPONSE",
    ],
    ["200 empty", { status: 200, body: "" }, "BAD_RESPONSE"],
    ["200 truncated json", { status: 200, body: "[{" }, "BAD_RESPONSE"],
    [
      "400",
      { status: 400, body: '{"error":"x","status":400}' },
      "BAD_RESPONSE",
    ],
    ["405", { status: 405, body: "" }, "BAD_RESPONSE"],
    ["410", { status: 410, body: "" }, "BAD_RESPONSE"],
    ["422", { status: 422, body: "" }, "BAD_RESPONSE"],
    ["204", { status: 204 }, "BAD_RESPONSE"],
  ];
  for (const [label, fault, expected] of cases) {
    const { fake, client } = harness();
    fake.failNext(fault);
    assert.equal(await codeOf(client.getJson("articles")), expected, label);
  }
});

test("the 30,000 offset limit: an HTTP error is BAD_RESPONSE, a 200 error body is handed to the caller", async () => {
  const fake400 = createFakeDev({
    ...sampleState(),
    maxOffset: 0,
  });
  const a = createDevClient({ fetch: fake400.fetch, sleep: async () => {} });
  assert.equal(
    await codeOf(
      a.getJson("articles", { username: "ben", per_page: 1, page: 2 }),
    ),
    "BAD_RESPONSE",
  );
  const fake200 = createFakeDev({
    ...sampleState(),
    maxOffset: 0,
    offsetLimitStatus: 200,
  });
  const b = createDevClient({ fetch: fake200.fetch, sleep: async () => {} });
  const res = await b.getJson("articles", {
    username: "ben",
    per_page: 1,
    page: 2,
  });
  assert.equal(res.status, 200);
  assert.match(
    (res.body as { error: string }).error,
    /^Pagination offset limited to/,
  );
});

test("a wrong key against the fake is BAD_CREDENTIALS; no key on a keyed route is BAD_RESPONSE", async () => {
  const wrong = harness({ apiKey: "ffffffffffffffffffffffff" });
  assert.equal(
    await codeOf(wrong.client.getJson("users/me")),
    "BAD_CREDENTIALS",
  );
  const none = harness();
  assert.equal(
    await codeOf(none.client.getJson("articles/me/published")),
    "BAD_RESPONSE",
  );
});

test("a 401 or 403 is final: not retried", async () => {
  const a = harness({ apiKey: API_KEY });
  a.fake.failNext({ status: 401 }, 10);
  await codeOf(a.client.getJson("users/me"));
  assert.equal(a.fake.requests.length, 1);
  const b = harness({ apiKey: API_KEY });
  b.fake.failNext({ status: 403 }, 10);
  await codeOf(b.client.getJson("users/me"));
  assert.equal(b.fake.requests.length, 1);
});

test("a 404 is final: not retried", async () => {
  const { fake, client } = harness();
  fake.failNext({ status: 404 }, 10);
  assert.equal((await client.getJson("articles/1")).status, 404);
  assert.equal(fake.requests.length, 1);
});

test("requests are spaced by the minimum gap, measured with the injected clock", async () => {
  const { client, sleeps, clock } = harness();
  await client.getJson("articles");
  assert.deepEqual(sleeps, []);
  await client.getJson("articles");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS]);
  assert.equal(MIN_REQUEST_GAP_MS, 400);
  clock.t += 10_000;
  await client.getJson("articles");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS]);
  clock.t += 100;
  await client.getJson("articles");
  assert.deepEqual(sleeps, [MIN_REQUEST_GAP_MS, MIN_REQUEST_GAP_MS - 100]);
});

test("the key only ever goes to dev.to, in the header, and never into an error, log or result", async () => {
  const logged: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map((m) => console[m]);
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  }
  const outputs: string[] = [];
  const allRequests: FakeDev["requests"] = [];
  try {
    const ok = harness({ apiKey: API_KEY });
    outputs.push(JSON.stringify(await ok.client.getJson("users/me")));
    outputs.push(
      JSON.stringify(await ok.client.getJson("articles/me/published")),
    );
    allRequests.push(...ok.fake.requests);

    const faults: FakeFault[] = [
      { status: 500 },
      { status: 429 },
      { status: 401, body: `{"error":"${API_KEY}"}` },
      { status: 403, body: `bad ${API_KEY}` },
      {
        status: 302,
        headers: { location: `https://evil.example/?t=${API_KEY}` },
      },
      { status: 200, body: `<html>${API_KEY}` },
      { status: 400, body: `bad ${API_KEY}` },
      { networkError: true },
    ];
    for (const fault of faults) {
      const { fake, client } = harness({ apiKey: API_KEY });
      fake.failNext(fault, 10);
      const error = await errorOf(client.getJson("users/me"));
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
    assert.equal(request.host, "dev.to");
    assert.ok(request.url.startsWith("https://dev.to/api/"));
    assert.ok(!request.url.includes(API_KEY));
    assert.equal(request.headers["api-key"], API_KEY);
  }
  for (const text of outputs) {
    assert.ok(!text.includes(API_KEY), text);
  }
});

test("an underlying fetch error never reaches the thrown error", async () => {
  const leaky = (async (input: RequestInfo | URL) => {
    throw new TypeError(`fetch failed for ${String(input)}`, {
      cause: new Error(`secret ${API_KEY}`),
    });
  }) as typeof fetch;
  const { client } = harness({ fetch: leaky, apiKey: API_KEY });
  const error = await errorOf(client.getJson("users/me"));
  assert.equal(error.code, "SITE_UNREACHABLE");
  assert.equal(error.cause, undefined);
  assert.ok(!error.message.includes(API_KEY));
  assert.ok(!error.message.includes("dev.to/api"));
  assert.ok(!/\d/.test(error.message));
});

test("the client never touches the global fetch", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("global fetch used");
  }) as typeof fetch;
  try {
    const { client } = harness();
    await client.getJson("articles");
  } finally {
    globalThis.fetch = original;
  }
});

test("requestCount counts every request, retries included", async () => {
  const { fake, client } = harness();
  assert.equal(client.requestCount(), 0);
  await client.getJson("articles");
  assert.equal(client.requestCount(), 1);
  fake.failNext({ status: 502 });
  await client.getJson("articles");
  assert.equal(client.requestCount(), 3);
});

test("the host's endpoint-policy refusal is BLOCKED_ENDPOINT, final, and carries nothing of it", async () => {
  for (const make of [
    () =>
      Object.assign(new Error(`blocked https://evil.example/?t=${API_KEY}`), {
        name: "EndpointPolicyError",
        code: "ENDPOINT_NOT_ALLOWED",
      }),
    () =>
      new TypeError("fetch failed", {
        cause: { code: "ENDPOINT_NOT_ALLOWED" },
      }),
  ]) {
    let calls = 0;
    const { client } = harness({
      apiKey: API_KEY,
      fetch: (async () => {
        calls += 1;
        throw make();
      }) as typeof fetch,
    });
    try {
      await client.getJson("users/me");
      assert.fail("expected a DevError");
    } catch (error) {
      assert.ok(error instanceof DevError);
      assert.equal(error.code, "BLOCKED_ENDPOINT");
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes("evil"));
      assert.ok(!error.message.includes(API_KEY));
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
  assert.equal(await codeOf(client.getJson("articles")), "SITE_UNREACHABLE");
  assert.equal(calls, 3);
});
