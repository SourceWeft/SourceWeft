/** Items requested per BookStack API list request (the API maximum `count`). */
export const PAGE_SIZE = 500;

/** At most this many pages are indexed per scan, across all selections. */
export const MAX_ITEMS = 5_000;

/** Upper bound on HTTP requests one scan may issue. */
export const MAX_REQUESTS = 2_000;

/** Wall-clock ceiling for one scan. */
export const SCAN_TIMEOUT_MS = 900_000;

/** Per-request timeout. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Response body ceiling, measured after decompression. */
export const MAX_RESPONSE_BYTES = 10_485_760;

/** Retries for a transient failure of one request. */
export const MAX_RETRIES = 2;

/** Wait before retrying a 429 that carries no `Retry-After` header. */
export const RETRY_DELAY_MS = 10_000;

/** Longest wait honoured for a retry or a `Retry-After` header. */
export const MAX_RETRY_DELAY_MS = 30_000;

/** Minimum gap between two requests to the same site. */
export const MIN_REQUEST_GAP_MS = 400;

/** Maximum selections (books, chapters and pages) a connector may hold. */
export const MAX_SELECTED_ITEMS = 500;

/** Rendered text ceiling per indexed page. */
export const MAX_TEXT_CHARS = 500_000;

/** Tag terms recorded in an item's metadata. */
export const MAX_METADATA_TERMS = 50;

/**
 * Wall-clock ceiling for one selection action or readiness check (a scan has
 * its own, {@link SCAN_TIMEOUT_MS}).
 */
export const ACTION_DEADLINE_MS = 60_000;

/** Times a list restarts after the site changes under it. */
export const MAX_SCAN_RESTARTS = 2;

/** Entries one browse or search action returns. */
export const MAX_BROWSE_ENTRIES = 500;

/** Sent on every BookStack request. */
export const BOOKSTACK_USER_AGENT =
  "SourceWeft-BookStackConnector/1.0 (+https://sourceweft.com)";
