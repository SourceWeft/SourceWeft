"use strict";
const ATTEMPTS = 3;

/**
 * Starts a browser, trying again when it dies from a segmentation fault while starting.
 *
 * Chromium reads an environment variable on one thread while another changes the environment,
 * and glibc before 2.41 may then read freed memory in `getenv`. It is rare and unrelated to the
 * page, which is not loaded yet. Every other launch error is thrown as it is.
 */
async function launchBrowser(browserType, options) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await browserType.launch(options);
    } catch (error) {
      if (
        attempt === ATTEMPTS ||
        !String(error?.message).includes("signal=SIGSEGV")
      )
        throw error;
      console.error(
        `Browser crashed while starting (attempt ${attempt} of ${ATTEMPTS}); starting it again.`,
      );
    }
  }
}
module.exports = { launchBrowser };
