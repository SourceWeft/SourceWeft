export type DevErrorCode =
  | "NOT_FOUND"
  | "SITE_UNREACHABLE"
  | "BAD_CREDENTIALS"
  | "BLOCKED_ENDPOINT"
  | "LINK_INVALID"
  | "RATE_LIMITED"
  | "BAD_RESPONSE"
  | "TOO_LARGE"
  | "CONFIG_INVALID";

/**
 * A fixed English message per code. It never contains a username, an id, the
 * API key or a response body: nothing from DEV or an underlying error is
 * forwarded, so an error can be surfaced to a member as-is.
 */
export const DEV_ERROR_MESSAGES: Record<DevErrorCode, string> = {
  NOT_FOUND: "A selected DEV user, organization or article could not be found.",
  SITE_UNREACHABLE: "DEV Community could not be reached.",
  BAD_CREDENTIALS: "The DEV API key was not accepted.",
  BLOCKED_ENDPOINT: "DEV Community answered with a redirect, which is refused.",
  LINK_INVALID:
    "DEV Community reported an article address that cannot be linked.",
  RATE_LIMITED: "DEV Community is limiting requests. Try again later.",
  BAD_RESPONSE: "DEV Community returned an unexpected response.",
  TOO_LARGE: "The DEV content is too large to read in one sync.",
  CONFIG_INVALID: "The DEV connector settings are not valid.",
};

const DEV_ERROR_STATUS: Record<DevErrorCode, number> = {
  NOT_FOUND: 422,
  SITE_UNREACHABLE: 502,
  BAD_CREDENTIALS: 401,
  BLOCKED_ENDPOINT: 422,
  LINK_INVALID: 502,
  RATE_LIMITED: 429,
  BAD_RESPONSE: 502,
  TOO_LARGE: 422,
  CONFIG_INVALID: 400,
};

/**
 * Error thrown by this package's DEV layer. `apps/backend` copies `status`,
 * `code` and `message` onto a `ConnectorError`. The message is one of the
 * fixed strings above: it never carries a username, an id, the API key or a
 * response body, and no `cause` is ever set.
 */
export class DevError extends Error {
  readonly status: number;
  readonly code: DevErrorCode;

  constructor(code: DevErrorCode) {
    super(DEV_ERROR_MESSAGES[code]);
    this.name = "DevError";
    this.status = DEV_ERROR_STATUS[code];
    this.code = code;
  }
}

export function isDevError(value: unknown): value is DevError {
  return value instanceof DevError;
}
