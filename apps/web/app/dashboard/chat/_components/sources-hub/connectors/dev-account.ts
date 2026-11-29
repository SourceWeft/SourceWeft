/**
 * What the DEV Community connector needs to know in the browser before a
 * connector exists. Only the shape is checked here; the server stays the
 * authority (its id and username patterns are in
 * packages/builtin-connector-dev).
 */

/** The public connector: published articles read without a credential. */
export const DEV_CONNECTOR_TYPE = "dev";
/** The account connector: the member's own DEV API key. */
export const DEV_ACCOUNT_CONNECTOR_TYPE = "dev_account";

export const DEV_USERNAME_MAX_LENGTH = 30;
export const DEV_API_KEY_MAX_LENGTH = 2000;

const USERNAME = /^[A-Za-z0-9_]{1,30}$/;
// A user or organization name as the selection id stores it.
const SOURCE_NAME = /^[a-z0-9_]{1,30}$/;
// `dev.to/<name>` with an optional scheme, `www.` and trailing slash; nothing
// else (no port, userinfo, query, fragment or further path).
const PROFILE_ADDRESS =
  /^(?:https?:\/\/)?(?:www\.)?dev\.to\/([A-Za-z0-9_]+)\/?$/i;

/** True for a DEV username: 1..30 letters, digits or underscores. */
export function isAcceptableDevUsername(value: string): boolean {
  return USERNAME.test(value);
}

/** True for a non-empty API key of bounded length. The key's own shape is not
 * checked: DEV may change it, and the readiness check is the authority. */
export function isAcceptableDevApiKey(value: string): boolean {
  return value.length > 0 && value.length <= DEV_API_KEY_MAX_LENGTH;
}

/**
 * The lower-case user or organization name in what a member typed: a bare
 * name, `@name` or a dev.to profile address. Returns null for anything else,
 * in particular an article address, whose first path segment is a user name
 * that would silently select the wrong thing.
 */
export function parseDevSourceName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const profile = PROFILE_ADDRESS.exec(trimmed);
  const name = (
    profile ? (profile[1] as string) : trimmed.replace(/^@/, "")
  ).toLowerCase();
  return SOURCE_NAME.test(name) ? name : null;
}

/** A kind-qualified selection item for a user or organization name. */
export function devSourceItem(
  kind: "user" | "org",
  name: string,
): { id: string; kind: "user" | "org" } {
  return { id: `${kind}:${name}`, kind };
}
