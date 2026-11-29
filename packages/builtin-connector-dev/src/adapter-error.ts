import type { ConnectorSyncReadinessResult } from "@sourceweft/contracts";
import { DevError, type DevErrorCode } from "./errors";

/**
 * An error shaped like the platform's `ConnectorError` (`statusCode`, `code`,
 * `message`), used at the adapter boundary. The package's own {@link DevError}
 * carries an un-prefixed code and a `status`; here the code is re-prefixed
 * `DEV_` so the orchestrator sees a namespaced, fixed-message error. The
 * message is always one of the package's fixed strings: it never echoes a
 * username, an id, the API key or anything DEV sent, and no `cause` is ever
 * carried across.
 */
export class DevAdapterError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DevAdapterError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** The fixed 400 for an action type this adapter does not implement. */
export function unsupportedActionError(): DevAdapterError {
  return new DevAdapterError(
    400,
    "DEV_UNSUPPORTED_ACTION",
    "Unsupported DEV action",
  );
}

/** The fixed 501 for a selection action whose implementation is not wired yet. */
export function actionNotAvailableError(): DevAdapterError {
  return new DevAdapterError(
    501,
    "DEV_ACTION_NOT_AVAILABLE",
    "This DEV action is not available yet.",
  );
}

/**
 * Crosses a DEV-layer failure over the adapter boundary (discover, extract,
 * the selection actions and the credential identity; readiness uses
 * {@link readinessFailure} on the raw error): a {@link DevError} keeps its fixed
 * status and message and takes the `DEV_` prefix on its code. Anything else (an
 * item skip, an abort, a programming error) is rethrown untouched.
 *
 * `BAD_CREDENTIALS` is the reconnect condition, not a retryable failure: it
 * becomes a 422 `DEV_REAUTH_REQUIRED`, whose `_REAUTH_REQUIRED` suffix the
 * orchestrator recognises to mark the account for reconnect (never a 401 that
 * could be read as a sign-out). Always throws.
 */
export function mapDevError(error: unknown): never {
  if (error instanceof DevError) {
    if (error.code === "BAD_CREDENTIALS") {
      throw new DevAdapterError(422, "DEV_REAUTH_REQUIRED", error.message);
    }
    throw new DevAdapterError(error.status, `DEV_${error.code}`, error.message);
  }
  throw error;
}

/**
 * The readiness reason a not-ready result reports for each error code. A bad
 * key (or a key of another account) is the reconnect condition
 * `reauth_required`; the rest map to the closest member-facing reason. None of
 * these strings carries DEV data.
 */
const READINESS_REASONS: Record<DevErrorCode, string> = {
  NOT_FOUND: "not_found",
  SITE_UNREACHABLE: "unreachable",
  BAD_CREDENTIALS: "reauth_required",
  BLOCKED_ENDPOINT: "blocked_endpoint",
  LINK_INVALID: "unreachable",
  RATE_LIMITED: "rate_limited",
  BAD_RESPONSE: "unreachable",
  TOO_LARGE: "unreachable",
  CONFIG_INVALID: "config_invalid",
};

/** A not-ready readiness result for a DEV-layer error, or null when the error
 * is not one this adapter can explain (it then bubbles up). */
export function readinessFailure(
  error: unknown,
): ConnectorSyncReadinessResult | null {
  if (!(error instanceof DevError)) return null;
  return {
    ready: false,
    reason: READINESS_REASONS[error.code],
    message: error.message,
  };
}
