import { createHash } from "node:crypto";
import { jobsRedisClient } from "../../shared/queue";

/**
 * Result bodies from the browser — page text, screenshots, tab lists — never
 * touch Postgres or logs. They live in a one-time Redis key for 60 seconds and
 * are read exactly once (Issue #810). The durable `browser_invocations` row
 * keeps only status, error code and a redacted URL.
 */

type ResultScope = { userId: string; deviceId: string; invocationId: string };

function key(scope: ResultScope) {
  const id = createHash("sha256")
    .update(JSON.stringify([scope.userId, scope.deviceId, scope.invocationId]))
    .digest("hex");
  return `sourceweft:browser-result:${id}`;
}

/** Hold a result body for one read. Overwrites any previous body for the id. */
export async function storeBrowserResult(
  scope: ResultScope,
  body: Record<string, unknown>,
): Promise<void> {
  const redis = await jobsRedisClient();
  await redis.set(key(scope), JSON.stringify(body), "EX", 60);
}

/**
 * Read and delete the result body. Returns null when the key is gone — already
 * consumed by an earlier caller of the same id, or expired — which the caller
 * turns into `RESULT_UNAVAILABLE`.
 */
export async function consumeBrowserResult(
  scope: ResultScope,
): Promise<Record<string, unknown> | null> {
  const redis = await jobsRedisClient();
  const value = await redis.eval(
    "local value=redis.call('GET',KEYS[1]); redis.call('DEL',KEYS[1]); return value",
    1,
    key(scope),
  );
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}
