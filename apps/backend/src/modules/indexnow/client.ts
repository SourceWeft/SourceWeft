/** The shared IndexNow endpoint; it forwards to every participating engine. */
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
/** The protocol's ceiling for one request. */
export const INDEXNOW_MAX_URLS_PER_REQUEST = 10_000;

export type IndexNowFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{ status: number }>;

/**
 * Tell IndexNow that `urls` changed. 200 and 202 both mean the list was
 * taken (202: the key file is still to be checked). Anything else throws with
 * the status, so the caller keeps its watermark and submits again later.
 */
export async function submitToIndexNow(input: {
  host: string;
  key: string;
  keyLocation: string;
  urls: string[];
  fetch: IndexNowFetch;
}): Promise<void> {
  for (
    let start = 0;
    start < input.urls.length;
    start += INDEXNOW_MAX_URLS_PER_REQUEST
  ) {
    const response = await input.fetch(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: input.host,
        key: input.key,
        keyLocation: input.keyLocation,
        urlList: input.urls.slice(start, start + INDEXNOW_MAX_URLS_PER_REQUEST),
      }),
    });
    if (response.status !== 200 && response.status !== 202)
      throw new Error(
        `IndexNow did not accept the submission: HTTP ${response.status}`,
      );
  }
}
