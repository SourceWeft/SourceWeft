/**
 * Retry for the on-screen evaluation's model calls (#793): only transient
 * provider failures (connection, timeout, 429, 5xx), at most two retries with
 * a fixed backoff, and always the same request to the same model -- a retry
 * never switches model or provider. Anything else fails at once, so a real
 * fault (bad request, auth, out of credit) still shows up as an error run.
 */

/** Wait before retry 1 and retry 2. */
export const EVAL_RETRY_DELAYS_MS = [2000, 6000] as const;

/** The first attempt plus every retry. */
export const MAX_ATTEMPTS_PER_RUN = 1 + EVAL_RETRY_DELAYS_MS.length;

/**
 * Gateway (`ModelGatewayError.code`) and Node socket codes that are transient
 * by themselves. Not `.retryable`: the gateway also marks message-only bugs
 * (UPSTREAM without a status) and STRUCTURED_OUTPUT retryable, and an answer
 * that was received must never be asked for again here.
 */
const TRANSIENT_CODES = new Set([
  "TIMEOUT",
  "STREAM_IDLE_TIMEOUT",
  "RATE_LIMIT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
]);

const TRANSIENT_MESSAGE =
  /connection error|timed out|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network error/i;

function statusOf(error: object): number | undefined {
  const candidate = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const value of [
    candidate.status,
    candidate.statusCode,
    candidate.response?.status,
  ]) {
    if (typeof value === "number") return value;
  }
  return undefined;
}

/**
 * Whether a failed call is worth sending again unchanged. A transient
 * gateway or socket code says yes. Otherwise an HTTP status, when there is
 * one, decides: 429 and 5xx are transient, every other status
 * is not. Without one, a connection or timeout failure is transient.
 */
export function isTransientProviderError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code } = error as { code?: unknown };
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  const status = statusOf(error);
  if (status !== undefined) return status === 429 || status >= 500;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "TimeoutError") return true;
  return typeof message === "string" && TRANSIENT_MESSAGE.test(message);
}

export type RetryResult<T> =
  | { ok: true; value: T; retries: number; retryErrors: string[] }
  | { ok: false; error: unknown; retries: number; retryErrors: string[] };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Calls `invoke` until it succeeds, a failure is not transient, or the
 * retries run out. `invoke` builds its own request each time (a fresh timeout
 * signal), but always for the same model and messages. `retryErrors` holds
 * the messages of the failures that were retried.
 */
export async function invokeWithTransientRetry<T>(
  invoke: () => Promise<T>,
  options: {
    delaysMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<RetryResult<T>> {
  const delays = options.delaysMs ?? EVAL_RETRY_DELAYS_MS;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const retryErrors: string[] = [];
  for (let attempt = 0; ; attempt++) {
    try {
      const value = await invoke();
      return { ok: true, value, retries: attempt, retryErrors };
    } catch (error) {
      if (attempt >= delays.length || !isTransientProviderError(error)) {
        return { ok: false, error, retries: attempt, retryErrors };
      }
      retryErrors.push(messageOf(error));
      await sleep(delays[attempt]!);
    }
  }
}

/**
 * A copy of a routed gateway configuration whose providers make one request
 * per call: no SDK/gateway retry inside an attempt, so the eval's own retry
 * is the only one and every attempt it counts is one HTTP request. Timeouts
 * stay as configured. The input (shared with `eval-table.ts`) is untouched.
 */
export function withoutGatewayRetries<
  T extends { providers: Record<string, { maxRetries: number }> },
>(routed: T): T {
  return {
    ...routed,
    providers: Object.fromEntries(
      Object.entries(routed.providers).map(([name, provider]) => [
        name,
        { ...provider, maxRetries: 0 },
      ]),
    ),
  };
}

export type AttemptRecord = {
  status: "read" | "tool_call" | "answered" | "error" | "invalid";
  retries: number;
  inputTokens?: number;
  outputTokens?: number;
};

/**
 * What was actually sent. A failed attempt throws, so it reports no usage
 * even though a provider may still have processed (and billed) it: reported
 * usage is complete only when no attempt went without it.
 */
export function accountAttempts(records: readonly AttemptRecord[]) {
  let attempts = 0;
  let retries = 0;
  let retriedRuns = 0;
  let repliedAfterRetry = 0;
  let gradedAfterRetry = 0;
  let attemptsWithoutUsage = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const record of records) {
    attempts += record.retries + 1;
    retries += record.retries;
    // Every retried attempt failed; so did the last one of an error run.
    attemptsWithoutUsage += record.retries;
    if (record.status === "error" || record.inputTokens === undefined) {
      attemptsWithoutUsage += 1;
    }
    if (record.retries > 0) {
      retriedRuns += 1;
      if (record.status !== "error") repliedAfterRetry += 1;
      if (record.status !== "error" && record.status !== "invalid") {
        gradedAfterRetry += 1;
      }
    }
    inputTokens += record.inputTokens ?? 0;
    outputTokens += record.outputTokens ?? 0;
  }
  return {
    runs: records.length,
    attempts,
    retries,
    retriedRuns,
    repliedAfterRetry,
    gradedAfterRetry,
    attemptsWithoutUsage,
    inputTokens,
    outputTokens,
    usageComplete: attemptsWithoutUsage === 0,
  };
}
