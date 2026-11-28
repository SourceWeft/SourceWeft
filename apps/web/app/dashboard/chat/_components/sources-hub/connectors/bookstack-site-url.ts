/**
 * BookStack facts the web needs for the add and rotate dialogs. These mirror
 * the rules the connector enforces server-side (`parseSiteUrl` and the stored
 * credential parser in packages/builtin-connector-bookstack) so a member gets
 * an immediate answer; only the shape is checked here and the server stays the
 * authority.
 */

export const BOOKSTACK_CONNECTOR_TYPE = "bookstack";
export const BOOKSTACK_SITE_URL_MAX_LENGTH = 512;
/** A real BookStack token id or secret is 32 alphanumeric characters; the
 * server accepts any printable ASCII up to this length. */
export const BOOKSTACK_TOKEN_MAX_LENGTH = 256;

const MAX_HOST_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

/** `https://` (lowercase), a host of letters, digits, dots and hyphens, and an
 * optional subfolder of unreserved characters and slashes. Nothing else: no
 * userinfo, port, bracket, query, fragment, percent sign or non-ASCII. */
const SHAPE = /^https:\/\/([A-Za-z0-9.-]+)((?:\/[A-Za-z0-9._~-]*)*)$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const FORBIDDEN_SUFFIXES = [".localhost", ".local", ".internal"];
/** Printable ASCII with no whitespace. */
const TOKEN_PART = /^[\x21-\x7e]+$/;

function isPublicHost(host: string): boolean {
  if (host.length > MAX_HOST_LENGTH || host === "localhost") return false;
  if (FORBIDDEN_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > MAX_LABEL_LENGTH) return false;
    if (!LABEL.test(label)) return false;
  }
  // A TLD starts with a letter, which rules out dotted, decimal and hex IPs.
  return /^[a-z]/.test(labels[labels.length - 1] as string);
}

function isValidPath(path: string): boolean {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  if (trimmed === "") return true;
  return trimmed
    .slice(1)
    .split("/")
    .every((segment) => segment !== "" && !/^\.+$/.test(segment));
}

/** True for an `https://` address of a public DNS host with an optional
 * subfolder. The value must already be trimmed. */
export function isAcceptableBookstackSiteUrl(value: string): boolean {
  if (value.length === 0 || value.length > BOOKSTACK_SITE_URL_MAX_LENGTH) {
    return false;
  }
  const match = SHAPE.exec(value);
  if (match === null) return false;
  return (
    isPublicHost((match[1] as string).toLowerCase()) &&
    isValidPath(match[2] as string)
  );
}

/** The normalised base the server stores for an acceptable address: a
 * lowercase host and no trailing slash. Callers check
 * {@link isAcceptableBookstackSiteUrl} first. */
export function normalizeBookstackSiteUrl(value: string): string {
  const match = SHAPE.exec(value);
  if (match === null) return value;
  const path = match[2] as string;
  const subfolder = path.endsWith("/") ? path.slice(0, -1) : path;
  return `https://${(match[1] as string).toLowerCase()}${subfolder}`;
}

/** The token secret: printable ASCII without whitespace. */
export function isAcceptableBookstackTokenSecret(value: string): boolean {
  return value.length <= BOOKSTACK_TOKEN_MAX_LENGTH && TOKEN_PART.test(value);
}

/** The token id is the credential's username; it also may not hold a colon,
 * which joins the id and the secret in the request header. */
export function isAcceptableBookstackTokenId(value: string): boolean {
  return isAcceptableBookstackTokenSecret(value) && !value.includes(":");
}
