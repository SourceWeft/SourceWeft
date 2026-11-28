import { config } from "../../shared/config";
import { runIndexNowPass, type IndexNowWatermark } from "./pass";

export { INDEXNOW_KEY_PATH, type IndexNowPassResult } from "./pass";

const WATERMARK_KEY = "indexnow:watermark";
/** Long enough to outlast any outage; after it, the next pass starts over. */
const WATERMARK_TTL_SECONDS = 30 * 24 * 60 * 60;
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The watermark lives in the shared Redis. A Redis error fails the pass
 * (unlike `shared/redis-cache`, which reads an error as a miss): a miss here
 * would restart the window and drop the changes in between.
 */
const redisWatermark: IndexNowWatermark = {
  async read() {
    const { jobsRedisClient } = await import("../../shared/queue");
    const raw = await (await jobsRedisClient()).get(WATERMARK_KEY);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  },
  async write(value) {
    const { jobsRedisClient } = await import("../../shared/queue");
    await (
      await jobsRedisClient()
    ).set(WATERMARK_KEY, String(value), "EX", WATERMARK_TTL_SECONDS);
  },
};

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`Sitemap read failed: HTTP ${response.status} for ${url}`);
  return response.text();
}

/** The key the web app publishes, or null while IndexNow is off. */
export function publishedIndexNowKey(): string | null {
  return config.indexNow.enabled ? config.indexNow.key : null;
}

/** Run one pass against the deployment's own site and the live endpoint. */
export function runConfiguredIndexNowPass() {
  return runIndexNowPass({
    settings: config.indexNow,
    siteUrl: config.auth.webBaseUrl,
    watermark: redisWatermark,
    fetchText,
    fetch: (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
  });
}
