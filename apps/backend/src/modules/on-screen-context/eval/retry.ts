/**
 * Retry for the on-screen evaluation's model calls (#793): only transient
 * provider failures (connection, timeout, 429, 5xx), at most two retries with
 * a fixed backoff, and always the same request to the same model -- a retry
 * never switches model or provider. Anything else fails at once, so a real
 * fault (bad request, auth, out of credit) still shows up as an error run.
 */

/** Wait before retry 1 and retry 2. */
export const EVAL_RETRY_DELAYS_MS = [2000, 6000] as const;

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
 * Whether a failed call is worth sending again unchanged. An HTTP status,
 * when there is one, decides: 429 and 5xx are transient, every other status
 * is not. Without one, a connection or timeout failure is transient.
 */
export function isTransientProviderError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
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
