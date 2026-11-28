export type BookstackErrorCode =
  | "SITE_URL_INVALID"
  | "SITE_UNREACHABLE"
  | "NOT_A_BOOKSTACK_SITE"
  | "BAD_CREDENTIALS"
  | "NO_API_ACCESS"
  | "BLOCKED_ENDPOINT"
  | "LINK_INVALID"
  | "RATE_LIMITED"
  | "BAD_RESPONSE"
  | "TOO_LARGE"
  | "CONFIG_INVALID";

/**
 * A fixed English message per code. It never contains the site address, the
 * API token, an id or a response body: nothing from the site or an underlying
 * error is forwarded, so an error can be surfaced to a member as-is.
 */
export const BOOKSTACK_ERROR_MESSAGES: Record<BookstackErrorCode, string> = {
  SITE_URL_INVALID: "The site address is not a valid public BookStack address.",
  SITE_UNREACHABLE: "The BookStack site could not be reached.",
  NOT_A_BOOKSTACK_SITE: "The address does not belong to a BookStack site.",
  BAD_CREDENTIALS: "The BookStack API token was not accepted.",
  NO_API_ACCESS:
    "The BookStack API token's user does not have the Access System API permission.",
  BLOCKED_ENDPOINT: "The BookStack site address is not allowed.",
  LINK_INVALID:
    "The BookStack site reported a page name that cannot be linked.",
  RATE_LIMITED: "The BookStack site is limiting requests. Try again later.",
  BAD_RESPONSE: "The BookStack site returned an unexpected response.",
  TOO_LARGE: "The BookStack content is too large to read in one sync.",
  CONFIG_INVALID: "The BookStack connector settings are not valid.",
};

const BOOKSTACK_ERROR_STATUS: Record<BookstackErrorCode, number> = {
  SITE_URL_INVALID: 400,
  SITE_UNREACHABLE: 502,
  NOT_A_BOOKSTACK_SITE: 422,
  BAD_CREDENTIALS: 401,
  NO_API_ACCESS: 403,
  BLOCKED_ENDPOINT: 422,
  LINK_INVALID: 502,
  RATE_LIMITED: 429,
  BAD_RESPONSE: 502,
  TOO_LARGE: 422,
  CONFIG_INVALID: 400,
};

/**
 * Error thrown by this package's BookStack layer. `apps/backend` copies
 * `status`, `code` and `message` onto a `ConnectorError`. The message is one of
 * the fixed strings above: it never carries the site address, the token, an id
 * or a response body, and no `cause` is ever set.
 */
export class BookstackError extends Error {
  readonly status: number;
  readonly code: BookstackErrorCode;

  constructor(code: BookstackErrorCode) {
    super(BOOKSTACK_ERROR_MESSAGES[code]);
    this.name = "BookstackError";
    this.status = BOOKSTACK_ERROR_STATUS[code];
    this.code = code;
  }
}

export function isBookstackError(value: unknown): value is BookstackError {
  return value instanceof BookstackError;
}
