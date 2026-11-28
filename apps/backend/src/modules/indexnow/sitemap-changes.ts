/**
 * Which public pages changed, read from the site's own sitemap.
 *
 * The sitemap is already the one place that says which pages are public and
 * when each last changed in a way that matters (`lastmod` is not restamped by
 * a sync). Reading it over HTTP keeps IndexNow from growing a second copy of
 * the URL and visibility rules, and covers every sitemap the site adds later.
 */
export type SitemapUrl = { url: string; modifiedAt: number };

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function unescapeXml(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m]!);
}

function firstTag(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block);
  return match ? unescapeXml(match[1]!.trim()) : null;
}

/** The child sitemaps a sitemap index lists. */
export function parseSitemapIndex(xml: string): string[] {
  if (!xml.includes("<sitemapindex"))
    throw new Error("Sitemap index is not a <sitemapindex> document");
  const urls: string[] = [];
  for (const match of xml.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/g)) {
    const loc = firstTag(match[1]!, "loc");
    if (!loc) throw new Error("Sitemap index entry has no <loc>");
    urls.push(loc);
  }
  return urls;
}

/**
 * The pages of one sitemap that carry a `lastmod`. A page without one has no
 * change time to compare, so it is never reported as changed.
 */
export function parseSitemapUrls(xml: string): SitemapUrl[] {
  if (!xml.includes("<urlset"))
    throw new Error("Sitemap is not a <urlset> document");
  const urls: SitemapUrl[] = [];
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = firstTag(match[1]!, "loc");
    if (!loc) throw new Error("Sitemap entry has no <loc>");
    const lastmod = firstTag(match[1]!, "lastmod");
    if (!lastmod) continue;
    const modifiedAt = Date.parse(lastmod);
    if (Number.isNaN(modifiedAt))
      throw new Error(`Sitemap entry has an invalid <lastmod>: ${lastmod}`);
    urls.push({ url: loc, modifiedAt });
  }
  return urls;
}

/**
 * Pages whose `lastmod` falls in `(since, until]`, newest first, read from
 * `${siteUrl}/sitemap.xml` and every sitemap it lists.
 *
 * Any sitemap that cannot be read or parsed fails the whole read: a partial
 * list would let the caller move its watermark past changes it never saw.
 * Only pages on the site's own host are returned, since those are the only
 * ones its key can vouch for.
 */
export async function readChangedSitemapUrls(input: {
  siteUrl: string;
  since: number;
  until: number;
  fetchText: (url: string) => Promise<string>;
}): Promise<string[]> {
  const origin = new URL(input.siteUrl).origin;
  const children = parseSitemapIndex(
    await input.fetchText(`${origin}/sitemap.xml`),
  );
  const changed = new Map<string, number>();
  for (const child of children) {
    if (new URL(child).origin !== origin)
      throw new Error(`Sitemap index lists another origin: ${child}`);
    for (const page of parseSitemapUrls(await input.fetchText(child))) {
      if (new URL(page.url).origin !== origin) continue;
      if (page.modifiedAt <= input.since || page.modifiedAt > input.until)
        continue;
      changed.set(
        page.url,
        Math.max(changed.get(page.url) ?? 0, page.modifiedAt),
      );
    }
  }
  return [...changed.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([url]) => url);
}
