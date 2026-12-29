import { ModelGatewayError } from "../../../shared/model-gateway/errors";
import { describe, expect, it } from "vitest";
import {
  accountAttempts,
  EVAL_RETRY_DELAYS_MS,
  invokeWithTransientRetry,
  isTransientProviderError,
  MAX_ATTEMPTS_PER_RUN,
  withoutGatewayRetries,
} from "./retry";

function withStatus(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

describe("isTransientProviderError", () => {
  it.each([
    ["the provider's connection error", new Error("Connection error.")],
    ["the provider's timeout", new Error("Request timed out.")],
    [
      "an AbortSignal.timeout abort",
      Object.assign(new Error("The operation was aborted due to timeout"), {
        name: "TimeoutError",
      }),
    ],
    ["a reset socket", new Error("read ECONNRESET")],
    ["a failed fetch", new TypeError("fetch failed")],
    ["a socket hang up", new Error("socket hang up")],
    ["a 429", withStatus("Too many requests", 429)],
    ["a 500", withStatus("Internal server error", 500)],
    ["a 503", withStatus("Service unavailable", 503)],
    [
      "a 502 on the response",
      Object.assign(new Error("Bad gateway"), { response: { status: 502 } }),
    ],
  ])("retries %s", (_label, error) => {
    expect(isTransientProviderError(error)).toBe(true);
  });

  it.each([
    ["a 400", withStatus("Bad request: invalid tool schema", 400)],
    ["a 401", withStatus("Unauthorized", 401)],
    ["a 402 (out of credit)", withStatus("Payment required", 402)],
    ["a 404", withStatus("Model not found", 404)],
    ["a plain bug", new TypeError("Cannot read properties of undefined")],
    ["a non-error value", "boom"],
    ["nothing", undefined],
  ])("does not retry %s", (_label, error) => {
    expect(isTransientProviderError(error)).toBe(false);
  });

  it("goes by the status before the message: a 400 that mentions a timeout is not retried", () => {
    expect(
      isTransientProviderError(withStatus("timeout must be a number", 400)),
    ).toBe(false);
  });
});

describe("invokeWithTransientRetry", () => {
  function fakeInvoker(outcomes: (Error | string)[]) {
    const calls: number[] = [];
    const invoke = async () => {
      calls.push(calls.length + 1);
      const outcome = outcomes[calls.length - 1];
      if (outcome === undefined) throw new Error("no more outcomes");
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    return { invoke, calls };
  }
  function fakeSleep() {
    const waits: number[] = [];
    return { sleep: async (ms: number) => void waits.push(ms), waits };
  }

  it("waits 2 s, then 6 s, between attempts", () => {
    expect(EVAL_RETRY_DELAYS_MS).toEqual([2000, 6000]);
  });

  it("returns the first success without a retry", async () => {
    const { invoke, calls } = fakeInvoker(["ok"]);
    const { sleep, waits } = fakeSleep();
    const result = await invokeWithTransientRetry(invoke, { sleep });
    expect(result).toEqual({
      ok: true,
      value: "ok",
      retries: 0,
      retryErrors: [],
    });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("retries a transient failure with backoff and returns the later success", async () => {
    const { invoke, calls } = fakeInvoker([
      new Error("Connection error."),
      new Error("Request timed out."),
      "ok",
    ]);
    const { sleep, waits } = fakeSleep();
    const result = await invokeWithTransientRetry(invoke, { sleep });
    expect(result).toEqual({
      ok: true,
      value: "ok",
      retries: 2,
      retryErrors: ["Connection error.", "Request timed out."],
    });
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([2000, 6000]);
  });

  it("gives up after two retries and returns the last error", async () => {
    const last = new Error("Request timed out.");
    const { invoke, calls } = fakeInvoker([
      new Error("Connection error."),
      withStatus("Service unavailable", 503),
      last,
      "never reached",
    ]);
    const { sleep, waits } = fakeSleep();
    const result = await invokeWithTransientRetry(invoke, { sleep });
    expect(result).toEqual({
      ok: false,
      error: last,
      retries: 2,
      retryErrors: ["Connection error.", "Service unavailable"],
    });
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([2000, 6000]);
  });

  it("does not retry a failure that is not transient", async () => {
    const error = withStatus("Bad request", 400);
    const { invoke, calls } = fakeInvoker([error, "never reached"]);
    const { sleep, waits } = fakeSleep();
    const result = await invokeWithTransientRetry(invoke, { sleep });
    expect(result).toEqual({ ok: false, error, retries: 0, retryErrors: [] });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("stops at a non-transient failure after a transient one", async () => {
    const error = withStatus("Unauthorized", 401);
    const { invoke, calls } = fakeInvoker([
      new Error("Connection error."),
      error,
      "never reached",
    ]);
    const { sleep, waits } = fakeSleep();
    const result = await invokeWithTransientRetry(invoke, { sleep });
    expect(result).toEqual({
      ok: false,
      error,
      retries: 1,
      retryErrors: ["Connection error."],
    });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2000]);
  });
});

describe("the gateway's own error type", () => {
  it.each([
    [
      "a TIMEOUT with an unmatched message",
      new ModelGatewayError({
        code: "TIMEOUT",
        message: "Request was aborted.",
      }),
    ],
    [
      "a RATE_LIMIT",
      new ModelGatewayError({ code: "RATE_LIMIT", message: "slow down" }),
    ],
    [
      "an UPSTREAM 503",
      new ModelGatewayError({
        code: "UPSTREAM",
        message: "Service unavailable",
        statusCode: 503,
      }),
    ],
  ])("retries %s", (_label, error) => {
    expect(isTransientProviderError(error)).toBe(true);
  });

  it.each([
    [
      "an UPSTREAM bug the gateway marks retryable",
      new ModelGatewayError({
        code: "UPSTREAM",
        message: "Cannot read properties of undefined",
      }),
    ],
    [
      "a STRUCTURED_OUTPUT failure",
      new ModelGatewayError({ code: "STRUCTURED_OUTPUT", message: "bad json" }),
    ],
    [
      "a QUOTA failure",
      new ModelGatewayError({ code: "QUOTA", message: "out of credit" }),
    ],
  ])("does not retry %s", (_label, error) => {
    expect(isTransientProviderError(error)).toBe(false);
  });
});

describe("withoutGatewayRetries", () => {
  it("sets every provider's own retries to 0 on a copy, keeping the timeout", () => {
    const routed = {
      versionId: "v",
      providers: {
        deepinfra: { kind: "deepinfra", timeoutMs: 30_000, maxRetries: 2 },
        other: { kind: "openrouter", timeoutMs: 10_000, maxRetries: 5 },
      },
      modelRoutes: {},
    };
    const copy = withoutGatewayRetries(routed);
    expect(copy.providers.deepinfra).toEqual({
      kind: "deepinfra",
      timeoutMs: 30_000,
      maxRetries: 0,
    });
    expect(copy.providers.other.maxRetries).toBe(0);
    // The shared target (also used by eval-table.ts) is not changed.
    expect(routed.providers.deepinfra.maxRetries).toBe(2);
    expect(routed.providers.other.maxRetries).toBe(5);
  });
});

describe("accountAttempts", () => {
  it("allows at most three attempts a run", () => {
    expect(MAX_ATTEMPTS_PER_RUN).toBe(3);
  });

  it("counts every attempt sent, and which of them reported no usage", () => {
    const summary = accountAttempts([
      // First attempt answered.
      { status: "read", retries: 0, inputTokens: 100, outputTokens: 10 },
      // Two failures, then an answer: the failures report no usage.
      { status: "answered", retries: 2, inputTokens: 100, outputTokens: 50 },
      // One failure, then an invalid reply: a reply, not a success.
      { status: "invalid", retries: 1, inputTokens: 100, outputTokens: 5 },
      // Every attempt failed.
      { status: "error", retries: 2 },
      // Failed at once with a non-transient error.
      { status: "error", retries: 0 },
    ]);
    expect(summary).toEqual({
      runs: 5,
      attempts: 1 + 3 + 2 + 3 + 1,
      retries: 5,
      retriedRuns: 3,
      repliedAfterRetry: 2,
      gradedAfterRetry: 1,
      attemptsWithoutUsage: 2 + 1 + 3 + 1,
      inputTokens: 300,
      outputTokens: 65,
      usageComplete: false,
    });
  });

  it("calls usage complete only when every attempt reported it", () => {
    expect(
      accountAttempts([
        { status: "read", retries: 0, inputTokens: 1, outputTokens: 1 },
      ]).usageComplete,
    ).toBe(true);
    expect(
      accountAttempts([{ status: "read", retries: 0 }]).usageComplete,
    ).toBe(false);
  });
});
