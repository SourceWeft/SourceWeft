import { createHash } from "node:crypto";
import type { ConnectorCredentialInput } from "@sourceweft/contracts";
import { BookstackError } from "./errors";
import { parseSiteUrl } from "./site-url";

/** Printable ASCII with no space: nothing that can break a header or a log
 * line. A real BookStack token part is 32 alphanumeric characters; this is
 * deliberately wider. */
const TOKEN_PART = /^[\x21-\x7E]{1,256}$/;

/**
 * The stored credential of a BookStack connector: the API token's id and
 * secret. Never logged, never placed in an error or a result; only the client
 * may put them, in the `Authorization` header of a request to the site's own
 * origin.
 */
export type BookstackCredential = { tokenId: string; tokenSecret: string };

/**
 * Parses the stored credential out of the account's `accessToken` (the JSON
 * `{ username, secret }` the create/rotate flow encrypted): the `username` is
 * the token id and the `secret` the token secret, and both must be non-empty
 * printable strings (the id may not contain a colon, which joins the two in the
 * header). A token that is not JSON, not an object, carries a field other than
 * those two, or holds a missing, empty, oversized or non-printable part is a
 * credential failure with a fixed message (`BAD_CREDENTIALS`, the reconnect
 * condition), so a damaged token reads exactly like one the site rejected and
 * nothing of it is echoed.
 */
export function parseStoredCredential(
  accessToken: string,
): BookstackCredential {
  const rejected = () => new BookstackError("BAD_CREDENTIALS");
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
  for (const name of Object.keys(record)) {
    if (name !== "username" && name !== "secret") throw rejected();
  }
  const { username, secret } = record;
  if (
    typeof username !== "string" ||
    typeof secret !== "string" ||
    !TOKEN_PART.test(username) ||
    !TOKEN_PART.test(secret) ||
    username.includes(":")
  ) {
    throw rejected();
  }
  return { tokenId: username, tokenSecret: secret };
}

/**
 * A stable, non-secret account identity for the credential connector:
 * `sha256("bookstack\n" + siteBase)`, hex. The token is never part of it, and
 * the site base is the normalised one {@link parseSiteUrl} produces, so a
 * different host or subfolder is a different account (the platform then asks
 * for a new token) while a rotated token (new id and secret) or another
 * selection keeps it. It is stored as the account's `providerAccountId`, so the
 * same BookStack site cannot be attached twice in one workspace. An unusable
 * address is a `SITE_URL_INVALID` error.
 */
export function bookstackCredentialIdentity(
  config: Record<string, unknown>,
  credential: ConnectorCredentialInput,
): string {
  const base = parseSiteUrl(
    typeof config.siteUrl === "string" ? config.siteUrl : "",
  );
  // The token is never part of the identity (a rotation keeps the account), but
  // an account without both its id and its secret cannot work: refuse it
  // before it is stored, without echoing either part.
  if (
    typeof credential?.username !== "string" ||
    credential.username === "" ||
    typeof credential.secret !== "string" ||
    credential.secret === ""
  ) {
    throw new BookstackError("BAD_CREDENTIALS");
  }
  return createHash("sha256").update(`bookstack\n${base}`).digest("hex");
}
