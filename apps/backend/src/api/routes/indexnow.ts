import type { Hono } from "hono";
import { publishedIndexNowKey } from "../../modules/indexnow";
import { ApiError } from "../response/api-response";

/**
 * The IndexNow key, for the web app to publish as the site's key file. Public
 * by design: the protocol proves host ownership by reading it from the site.
 * Not found while IndexNow is off, so a disabled deployment publishes nothing.
 */
export function registerIndexNowRoutes(app: Hono) {
  app.get("/v1/indexnow/key", (c) => {
    const key = publishedIndexNowKey();
    if (!key) throw ApiError.notFound();
    return c.text(key, 200, { "cache-control": "public, max-age=300" });
  });
}
