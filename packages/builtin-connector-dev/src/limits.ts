/** Articles requested per DEV list page (the API maximum `per_page`). */
export const PER_PAGE = 1000;

/** At most this many articles are indexed per scan, across all selections. */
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

/** Wait before a retry that has no `Retry-After` header. */
export const RETRY_DELAY_MS = 10_000;

/** Longest wait honoured for a retry or a `Retry-After` header. */
export const MAX_RETRY_DELAY_MS = 30_000;

/** Minimum gap between two requests to dev.to. */
export const MIN_REQUEST_GAP_MS = 400;

/** Maximum selections (users, organizations and articles) a connector may hold. */
export const MAX_SELECTED_ITEMS = 500;

/** Rendered text ceiling per indexed article. */
export const MAX_TEXT_CHARS = 500_000;

/** Tag names recorded in an item's metadata. */
export const MAX_METADATA_TERMS = 50;

/**
 * Wall-clock ceiling for one selection action or readiness check (a scan has
 * its own, {@link SCAN_TIMEOUT_MS}).
 */
export const ACTION_DEADLINE_MS = 60_000;

/** Times a scan restarts after the list changes under it. */
export const MAX_SCAN_RESTARTS = 2;

/**
 * Users and organizations a readiness check looks up (in selection order);
 * the rest are left to the scan. One lookup costs a request at the request
 * gap, so this keeps readiness within {@link ACTION_DEADLINE_MS}.
 */
export const MAX_READINESS_LOOKUPS = 100;

/** Entries one browse or search action returns. */
export const MAX_BROWSE_ENTRIES = 500;

/** Sent on every DEV request. */
export const DEV_USER_AGENT =
  "SourceWeft-DevConnector/1.0 (+https://sourceweft.com)";

/**
 * Longest article slug accepted. Real dev.to slugs run well past 100
 * characters (210 were seen on a busy account); the alphabet is always
 * `[A-Za-z0-9_-]`. Shared by the list parser, the client path check and the
 * article-URL search.
 */
export const MAX_SLUG_LENGTH = 255;

/** An article slug: plain characters, 1..{@link MAX_SLUG_LENGTH} of them. */
export const ARTICLE_SLUG = new RegExp(`^[A-Za-z0-9_-]{1,${MAX_SLUG_LENGTH}}$`);
