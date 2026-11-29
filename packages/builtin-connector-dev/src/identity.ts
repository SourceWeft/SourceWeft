import { createHash } from "node:crypto";
import type { ConnectorCredentialInput } from "@sourceweft/contracts";
import { DevError } from "./errors";

/** The stored credential of the account connector: the member's DEV username
 * and API key. Never logged, never placed in a URL, an error or a result. */
export type DevCredential = { username: string; secret: string };

/** A DEV username: letters, digits and underscore, at most 30. */
const USERNAME = /^[A-Za-z0-9_]{1,30}$/;

/**
 * Parses the stored credential out of the account's `accessToken` (the JSON
 * `{ username, secret }` the create/rotate flow encrypted). Nothing else is
 * accepted: an extra field, a missing or empty value, a non-string, or a
 * username that is not a DEV username is a credential failure. The error is a
 * fixed-message `BAD_CREDENTIALS` that never echoes the value, so a malformed
 * or empty token reads as "the account needs to reconnect", exactly like a key
 * DEV rejected.
 */
export function parseStoredCredential(accessToken: string): DevCredential {
  const rejected = () => new DevError("BAD_CREDENTIALS");
  let parsed: unknown;
  try {
    parsed = JSON.parse(accessToken);
  } catch {
    throw rejected();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw rejected();
  }
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !("username" in record) || !("secret" in record)) {
    throw rejected();
  }
  const { username, secret } = record;
  if (
    typeof username !== "string" ||
    typeof secret !== "string" ||
    secret.length === 0 ||
    !USERNAME.test(username)
  ) {
    throw rejected();
  }
  return { username, secret };
}

/**
 * A stable, non-secret account identity for the account connector:
 * `sha256("dev\n" + lower(username))`, hex. The API key is never part of it, so
 * rotating the key keeps the account, and one DEV user is one connector per
 * workspace whatever the case the username was typed in. The platform stores it
 * as the account's `providerAccountId`. A username that is not a DEV username is
 * rejected without being echoed.
 */
export function devCredentialIdentity(
  _config: Record<string, unknown>,
  credential: ConnectorCredentialInput,
): string {
  const { username } = credential;
  if (typeof username !== "string" || !USERNAME.test(username)) {
    throw new DevError("BAD_CREDENTIALS");
  }
  return createHash("sha256")
    .update(`dev\n${username.toLowerCase()}`)
    .digest("hex");
}
