import { submitToIndexNow, type IndexNowFetch } from "./client";
import { readChangedSitemapUrls } from "./sitemap-changes";
import type { IndexNowSettings } from "../../shared/indexnow-settings";

/** The path the web app serves the key file at. */
export const INDEXNOW_KEY_PATH = "/indexnow-key.txt";
/**
 * The most pages one pass submits. A pass that finds more submits the newest
 * and reports the rest as skipped; they are not carried over, because a burst
 * that large is a bulk restamp rather than pages a reader would see changed.
 */
export const INDEXNOW_MAX_URLS_PER_PASS = 10_000;

/** Where the last submitted change time is kept between passes. */
export type IndexNowWatermark = {
  read(): Promise<number | null>;
  write(value: number): Promise<void>;
};

export type IndexNowPassResult =
  | { status: "disabled" }
  /** First pass: the watermark was set and nothing was submitted. */
  | { status: "started" }
  | { status: "submitted"; submitted: number; skipped: number };

/**
 * One IndexNow pass: submit the pages whose sitemap `lastmod` is newer than
 * the watermark, then move the watermark to this pass's start.
 *
 * The first pass after the feature is turned on (or after the watermark was
 * lost) submits nothing: IndexNow is for changes, and the pages that already
 * exist reach search engines through the sitemap. The watermark moves only
 * after the sitemap was read in full and the submission was accepted, so a
 * failed pass is repeated over the same window.
 */
export async function runIndexNowPass(input: {
  settings: IndexNowSettings;
  siteUrl: string;
  watermark: IndexNowWatermark;
  fetchText: (url: string) => Promise<string>;
  fetch: IndexNowFetch;
  now?: () => number;
}): Promise<IndexNowPassResult> {
  if (!input.settings.enabled) return { status: "disabled" };
  const startedAt = (input.now ?? Date.now)();
  const since = await input.watermark.read();
  if (since === null) {
    await input.watermark.write(startedAt);
    return { status: "started" };
  }
  const changed = await readChangedSitemapUrls({
    siteUrl: input.siteUrl,
    since,
    until: startedAt,
    fetchText: input.fetchText,
  });
  const urls = changed.slice(0, INDEXNOW_MAX_URLS_PER_PASS);
  if (urls.length > 0) {
    const site = new URL(input.siteUrl);
    await submitToIndexNow({
      host: site.host,
      key: input.settings.key,
      keyLocation: `${site.origin}${INDEXNOW_KEY_PATH}`,
      urls,
      fetch: input.fetch,
    });
  }
  await input.watermark.write(startedAt);
  return {
    status: "submitted",
    submitted: urls.length,
    skipped: changed.length - urls.length,
  };
}
