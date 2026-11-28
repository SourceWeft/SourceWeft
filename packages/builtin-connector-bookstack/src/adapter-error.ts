import type { ConnectorSyncReadinessResult } from "@sourceweft/contracts";
import { BookstackError, type BookstackErrorCode } from "./errors";

/**
 * An error shaped like the platform's `ConnectorError` (`statusCode`, `code`,
 * `message`), used at the adapter boundary. The package's own
 * {@link BookstackError} carries an un-prefixed code and a `status`; here the
 * code is re-prefixed `BOOKSTACK_` so the orchestrator sees a namespaced,
 * fixed-message error. The message is always one of the package's fixed
 * strings: it never echoes the site address, the API token, an id or anything a
 * site sent, and no `cause` is ever carried across.
 */
export class BookstackAdapterError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "BookstackAdapterError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** The fixed 400 for a selection-action request the adapter cannot accept. */
export function invalidRequestError(): BookstackAdapterError {
  return new BookstackAdapterError(
    400,
    "BOOKSTACK_INVALID_REQUEST",
    "The BookStack action request is not valid.",
  );
}

/** The fixed 400 for an action type this adapter does not implement. */
export function unsupportedActionError(): BookstackAdapterError {
  return new BookstackAdapterError(
    400,
    "BOOKSTACK_UNSUPPORTED_ACTION",
    "Unsupported BookStack action",
  );
}

/**
 * Crosses a BookStack-layer failure over the adapter boundary (discover,
 * extract, the selection actions and the credential identity; readiness uses
 * {@link readinessFailure} on the raw error): a {@link BookstackError} keeps
 * its fixed status and message and takes the `BOOKSTACK_` prefix on its code.
 * Anything else (an item skip, an abort, a programming error) is rethrown
 * untouched.
 *
 * `BAD_CREDENTIALS` is the reconnect condition, not a retryable failure: it
 * becomes a 422 `BOOKSTACK_REAUTH_REQUIRED`, whose `_REAUTH_REQUIRED` suffix
 * the orchestrator recognises to mark the account for reconnect (never a 401
 * that could be read as a sign-out). `NO_API_ACCESS` is not: the token works
 * but its user may not use the API, which a new token does not fix, so it keeps
 * its own code. Always throws.
 */
export function mapBookstackError(error: unknown): never {
  if (error instanceof BookstackError) {
    if (error.code === "BAD_CREDENTIALS") {
      throw new BookstackAdapterError(
        422,
        "BOOKSTACK_REAUTH_REQUIRED",
        error.message,
      );
    }
    throw new BookstackAdapterError(
      error.status,
      `BOOKSTACK_${error.code}`,
      error.message,
    );
  }
  throw error;
}

/**
 * The readiness reason a not-ready result reports for each error code. A bad
 * token is the reconnect condition `reauth_required`; a user without API access
 * is its own reason (reconnecting does not help); the rest map to the closest
 * member-facing reason. None of these strings carries site data.
 */
const READINESS_REASONS: Record<BookstackErrorCode, string> = {
  SITE_URL_INVALID: "config_invalid",
  CONFIG_INVALID: "config_invalid",
  SITE_UNREACHABLE: "unreachable",
  NOT_A_BOOKSTACK_SITE: "not_a_bookstack_site",
  BAD_CREDENTIALS: "reauth_required",
  NO_API_ACCESS: "no_api_access",
  BLOCKED_ENDPOINT: "blocked_endpoint",
  LINK_INVALID: "unreachable",
  RATE_LIMITED: "rate_limited",
  BAD_RESPONSE: "unreachable",
  TOO_LARGE: "unreachable",
};

/** A not-ready readiness result for a BookStack-layer error, or null when the
 * error is not one this adapter can explain (it then bubbles up). */
export function readinessFailure(
  error: unknown,
): ConnectorSyncReadinessResult | null {
  if (!(error instanceof BookstackError)) return null;
  return {
    ready: false,
    reason: READINESS_REASONS[error.code],
    message: error.message,
  };
}
