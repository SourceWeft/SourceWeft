import { expect, test, vi } from "vitest";
import { INDEXNOW_ENDPOINT, submitToIndexNow } from "./client";
import {
  INDEXNOW_MAX_URLS_PER_PASS,
  runIndexNowPass,
  type IndexNowWatermark,
} from "./pass";
import {
  parseSitemapIndex,
  parseSitemapUrls,
  readChangedSitemapUrls,
} from "./sitemap-changes";

const SITE = "https://example.test";
const at = (iso: string) => Date.parse(iso);

function index(...children: string[]) {
  return `<?xml version="1.0"?><sitemapindex>${children
    .map((c) => `<sitemap><loc>${c}</loc></sitemap>`)
    .join("")}</sitemapindex>`;
}
function urlset(...pages: Array<[string, string?]>) {
  return `<?xml version="1.0"?><urlset>${pages
    .map(
      ([loc, lastmod]) =>
        `<url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}<changefreq>weekly</changefreq></url>`,
    )
    .join("")}</urlset>`;
}
function site(files: Record<string, string>) {
  return vi.fn(async (url: string) => {
    const body = files[url];
    if (body === undefined) throw new Error(`unexpected fetch ${url}`);
    return body;
  });
}
function memoryWatermark(initial: number | null) {
  let value = initial;
  const port: IndexNowWatermark = {
    read: vi.fn(async () => value),
    write: vi.fn(async (next: number) => {
      value = next;
    }),
  };
  return { port, current: () => value };
}
const accepted = () => vi.fn(async () => ({ status: 200 }));
const on = { enabled: true, key: "abcd1234" };

test("sitemap parsing reads locations, unescapes them and keeps only dated pages", () => {
  expect(
    parseSitemapIndex(index(`${SITE}/a.xml`, `${SITE}/b.xml?x=1&amp;y=2`)),
  ).toEqual([`${SITE}/a.xml`, `${SITE}/b.xml?x=1&y=2`]);
  expect(
    parseSitemapUrls(
      urlset(
        [`${SITE}/mcp/a%2Fb`, "2026-11-20T00:00:00.000Z"],
        [`${SITE}/about`],
      ),
    ),
  ).toEqual([
    { url: `${SITE}/mcp/a%2Fb`, modifiedAt: at("2026-11-20T00:00:00.000Z") },
  ]);
});

test("a document of the wrong kind or a bad lastmod is an error, not an empty list", () => {
  expect(() => parseSitemapIndex(urlset())).toThrow(/sitemapindex/);
  expect(() => parseSitemapUrls("<html>down</html>")).toThrow(/urlset/);
  expect(() => parseSitemapUrls(urlset([`${SITE}/x`, "yesterday"]))).toThrow(
    /invalid <lastmod>/,
  );
});

test("changed pages are those after the watermark and up to the pass start, newest first", async () => {
  const fetchText = site({
    [`${SITE}/sitemap.xml`]: index(`${SITE}/one.xml`, `${SITE}/two.xml`),
    [`${SITE}/one.xml`]: urlset(
      [`${SITE}/old`, "2026-11-01T00:00:00Z"],
      [`${SITE}/edge`, "2026-11-10T00:00:00Z"],
      [`${SITE}/mid`, "2026-11-12T00:00:00Z"],
      [`${SITE}/undated`],
    ),
    [`${SITE}/two.xml`]: urlset(
      [`${SITE}/new`, "2026-11-14T00:00:00Z"],
      [`${SITE}/future`, "2026-11-16T00:00:00Z"],
      ["https://other.test/page", "2026-11-13T00:00:00Z"],
    ),
  });
  expect(
    await readChangedSitemapUrls({
      siteUrl: SITE,
      since: at("2026-11-10T00:00:00Z"),
      until: at("2026-11-15T00:00:00Z"),
      fetchText,
    }),
  ).toEqual([`${SITE}/new`, `${SITE}/mid`]);
});

test("a child sitemap on another origin fails the read", async () => {
  await expect(
    readChangedSitemapUrls({
      siteUrl: SITE,
      since: 0,
      until: 1,
      fetchText: site({
        [`${SITE}/sitemap.xml`]: index("https://other.test/one.xml"),
      }),
    }),
  ).rejects.toThrow(/another origin/);
});

test("a submission carries the host, key, key location and URL list", async () => {
  const fetch = accepted();
  await submitToIndexNow({
    host: "example.test",
    key: "abcd1234",
    keyLocation: `${SITE}/indexnow-key.txt`,
    urls: [`${SITE}/a`, `${SITE}/b`],
    fetch,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0] as unknown as [
    string,
    { method: string; body: string },
  ];
  expect(url).toBe(INDEXNOW_ENDPOINT);
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toEqual({
    host: "example.test",
    key: "abcd1234",
    keyLocation: `${SITE}/indexnow-key.txt`,
    urlList: [`${SITE}/a`, `${SITE}/b`],
  });
});

test("202 is accepted and any other status throws with the status", async () => {
  const base = {
    host: "example.test",
    key: "abcd1234",
    keyLocation: `${SITE}/indexnow-key.txt`,
    urls: [`${SITE}/a`],
  };
  await submitToIndexNow({ ...base, fetch: async () => ({ status: 202 }) });
  for (const status of [400, 403, 422, 429, 500])
    await expect(
      submitToIndexNow({ ...base, fetch: async () => ({ status }) }),
    ).rejects.toThrow(new RegExp(`HTTP ${status}`));
});

test("a disabled deployment reads nothing and submits nothing", async () => {
  const watermark = memoryWatermark(null);
  const fetchText = site({});
  const fetch = accepted();
  expect(
    await runIndexNowPass({
      settings: { enabled: false, key: "abcd1234" },
      siteUrl: SITE,
      watermark: watermark.port,
      fetchText,
      fetch,
    }),
  ).toEqual({ status: "disabled" });
  expect(watermark.port.read).not.toHaveBeenCalled();
  expect(fetchText).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("the first pass only sets the watermark: existing pages are not submitted", async () => {
  const watermark = memoryWatermark(null);
  const fetchText = site({});
  const fetch = accepted();
  expect(
    await runIndexNowPass({
      settings: on,
      siteUrl: SITE,
      watermark: watermark.port,
      fetchText,
      fetch,
      now: () => 5_000,
    }),
  ).toEqual({ status: "started" });
  expect(watermark.current()).toBe(5_000);
  expect(fetchText).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("a pass submits what changed since the watermark and then moves it", async () => {
  const watermark = memoryWatermark(at("2026-11-10T00:00:00Z"));
  const fetch = accepted();
  const now = at("2026-11-15T00:00:00Z");
  expect(
    await runIndexNowPass({
      settings: on,
      siteUrl: `${SITE}/`,
      watermark: watermark.port,
      fetchText: site({
        [`${SITE}/sitemap.xml`]: index(`${SITE}/one.xml`),
        [`${SITE}/one.xml`]: urlset(
          [`${SITE}/old`, "2026-11-01T00:00:00Z"],
          [`${SITE}/new`, "2026-11-14T00:00:00Z"],
        ),
      }),
      fetch,
      now: () => now,
    }),
  ).toEqual({ status: "submitted", submitted: 1, skipped: 0 });
  const body = JSON.parse(
    (fetch.mock.calls[0] as unknown as [string, { body: string }])[1].body,
  );
  expect(body.urlList).toEqual([`${SITE}/new`]);
  expect(body.keyLocation).toBe(`${SITE}/indexnow-key.txt`);
  expect(body.host).toBe("example.test");
  expect(watermark.current()).toBe(now);
});

test("a pass with no changes submits nothing and still moves the watermark", async () => {
  const watermark = memoryWatermark(at("2026-11-10T00:00:00Z"));
  const fetch = accepted();
  expect(
    await runIndexNowPass({
      settings: on,
      siteUrl: SITE,
      watermark: watermark.port,
      fetchText: site({
        [`${SITE}/sitemap.xml`]: index(`${SITE}/one.xml`),
        [`${SITE}/one.xml`]: urlset([`${SITE}/old`, "2026-11-01T00:00:00Z"]),
      }),
      fetch,
      now: () => at("2026-11-15T00:00:00Z"),
    }),
  ).toEqual({ status: "submitted", submitted: 0, skipped: 0 });
  expect(fetch).not.toHaveBeenCalled();
  expect(watermark.current()).toBe(at("2026-11-15T00:00:00Z"));
});

test("a failed sitemap read or a rejected submission leaves the watermark where it was", async () => {
  const since = at("2026-11-10T00:00:00Z");
  const files = {
    [`${SITE}/sitemap.xml`]: index(`${SITE}/one.xml`, `${SITE}/two.xml`),
    [`${SITE}/one.xml`]: urlset([`${SITE}/new`, "2026-11-14T00:00:00Z"]),
  };
  const broken = memoryWatermark(since);
  const fetch = accepted();
  await expect(
    runIndexNowPass({
      settings: on,
      siteUrl: SITE,
      watermark: broken.port,
      // two.xml is missing: the read fails after one.xml was read.
      fetchText: site(files),
      fetch,
      now: () => at("2026-11-15T00:00:00Z"),
    }),
  ).rejects.toThrow(/unexpected fetch/);
  expect(fetch).not.toHaveBeenCalled();
  expect(broken.current()).toBe(since);

  const rejected = memoryWatermark(since);
  await expect(
    runIndexNowPass({
      settings: on,
      siteUrl: SITE,
      watermark: rejected.port,
      fetchText: site({ ...files, [`${SITE}/two.xml`]: urlset() }),
      fetch: async () => ({ status: 403 }),
      now: () => at("2026-11-15T00:00:00Z"),
    }),
  ).rejects.toThrow(/HTTP 403/);
  expect(rejected.current()).toBe(since);
});

test("a burst above the per-pass ceiling submits the newest pages and reports the rest", async () => {
  const pages = Array.from(
    { length: INDEXNOW_MAX_URLS_PER_PASS + 3 },
    (_, i) =>
      [
        `${SITE}/p${i}`,
        new Date(at("2026-11-12T00:00:00Z") + i * 1000).toISOString(),
      ] as [string, string],
  );
  const fetch = accepted();
  expect(
    await runIndexNowPass({
      settings: on,
      siteUrl: SITE,
      watermark: memoryWatermark(at("2026-11-10T00:00:00Z")).port,
      fetchText: site({
        [`${SITE}/sitemap.xml`]: index(`${SITE}/one.xml`),
        [`${SITE}/one.xml`]: urlset(...pages),
      }),
      fetch,
      now: () => at("2026-11-15T00:00:00Z"),
    }),
  ).toEqual({
    status: "submitted",
    submitted: INDEXNOW_MAX_URLS_PER_PASS,
    skipped: 3,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const list = JSON.parse(
    (fetch.mock.calls[0] as unknown as [string, { body: string }])[1].body,
  ).urlList as string[];
  expect(list[0]).toBe(`${SITE}/p${INDEXNOW_MAX_URLS_PER_PASS + 2}`);
  expect(list).not.toContain(`${SITE}/p0`);
});
