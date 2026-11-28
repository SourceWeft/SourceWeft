import { internalApiBaseUrl } from "../../lib/internal-api-base-url";

export const dynamic = "force-dynamic";

/**
 * The site's IndexNow key file. A search engine that receives a submission
 * reads this to check that the submitter controls the host. The key is a
 * backend setting, so it is read from the API rather than configured twice;
 * while IndexNow is off the API has no key and this is not found.
 */
export async function GET() {
  const response = await fetch(`${internalApiBaseUrl()}/v1/indexnow/key`, {
    cache: "no-store",
  });
  if (response.status === 404) return new Response("Not found", { status: 404 });
  // Any other failure is an outage, not "no key": say so instead of serving a
  // page a search engine would take for a missing or wrong key.
  if (!response.ok) return new Response("Unavailable", { status: 503 });
  return new Response(await response.text(), {
    headers: {
      "cache-control": "public, max-age=300",
      "content-type": "text/plain; charset=utf-8",
    },
  });
}
