import { runConfiguredIndexNowPass } from "../../modules/indexnow";
import { logger } from "../../shared/logger";

/**
 * How often the IndexNow pass runs: once an hour, and once at scheduler start.
 * A pass reads the site's sitemaps (a few dozen requests) and makes at most
 * one submission, so it runs in the scheduler itself. The watermark it keeps
 * makes a restart's extra pass harmless: it covers only what changed since
 * the last one.
 */
export const INDEXNOW_INTERVAL_MS = 60 * 60 * 1000;

// The interval timer must never start a second pass over one that is stuck on
// the network; two passes would submit the same window twice.
let running = false;

/** Run one IndexNow pass, unless one is running. */
export async function scheduleIndexNow(): Promise<boolean> {
  if (running) {
    logger.info("IndexNow pass still running; skipping this interval");
    return false;
  }
  running = true;
  try {
    const result = await runConfiguredIndexNowPass();
    logger.info("IndexNow pass finished", result);
    return true;
  } finally {
    running = false;
  }
}
