/**
 * On-screen judgement evaluation (#793, design section 9, plan Task 9): does
 * the chat agent read the page beside the side panel (`read_current_page`,
 * with the right `want`) when it should, use the preview open in the web app
 * when that is what the question is about, and leave the page alone otherwise?
 *
 *   pnpm --filter @sourceweft/backend exec tsx -r dotenv/config \
 *     scripts/eval-on-screen.ts --out <file.json> \
 *     [--only should_read|preview|should_not_read|held_out ...] [--want text ...] \
 *     [--runs 3] [--concurrency 4] [--price-in <usd per M>] [--price-out <usd per M>]
 *
 *   --dry-run builds every prompt and prints the call count, the input tokens
 *   of each call and the cost estimate. It makes no model call and needs no
 *   credential (the backend configuration still has to load).
 *
 * Each case's first model request is assembled by the production prompt code
 * (`src/modules/on-screen-context/eval/assemble.ts` says which parts and what
 * is replaced), then sent once per run to the production chat model with
 * `invoke` (not streaming), and only the first step is recorded: which tools
 * it called, with which arguments. No tool runs and nothing is written to the
 * database.
 *
 * Each run gets a status: read / tool_call / answered are graded; error
 * (network, timeout, provider) and invalid (malformed tool calls, tool-call
 * text in the content, an empty reply) are counted apart and left out of the
 * pass rates. More than 5% of them makes the whole run NOT VALID (exit 1).
 * A transient provider failure (connection, timeout, 429, 5xx) is sent again
 * unchanged, to the same model, up to 2 times (after 2 s, then 6 s; see
 * `eval/retry.ts`); a run is an error only when every attempt failed. This is
 * the only retry: for this eval the gateway's own SDK retries are set to 0
 * (`withoutGatewayRetries`, on the eval's copy of the target; production and
 * `eval-table.ts` keep their 2), so each attempt is exactly one HTTP request.
 * Each attempt is bounded by the target's gateway timeout as configured
 * (30 s) and, as an outer guard, CALL_TIMEOUT_MS. The summary reports
 * attempts sent and retries, and marks reported usage as a lower bound when
 * any attempt failed: a failed attempt reports no usage, though the provider
 * may still bill it. The dry run's worst case counts every call sent 3 times.
 *
 * Target model: the production DeepInfra chat route, exactly as
 * `scripts/eval-table.ts --chat-target deepinfra` builds it
 * (`buildDeepInfraEvalTarget`, `chat-default` -> DeepInfra
 * `deepseek-ai/DeepSeek-V4.1-Flash-1017`, thinking off), from code constants
 * and DEEPINFRA_API_KEY; no other target is ever used.
 *
 * A should-read case whose `want` this build never offers (screenshot until
 * Task 10) is listed and skipped: it could only fail.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BaseMessage } from "@langchain/core/messages";
import type { CurrentPageWant } from "@sourceweft/contracts/on-screen";

const CATEGORIES = [
  "should_read",
  "preview",
  "should_not_read",
  "held_out",
] as const;
type Category = (typeof CATEGORIES)[number];
const WANTS = ["text", "screenshot", "tabs"] as const;

/** First step only: a tool call is short, an answer is cut here. */
const OUTPUT_TOKEN_CAP = 512;
/** Expected output of a first step that is a tool call (call + reason). */
const TOOL_CALL_OUTPUT_TOKENS = 100;
/** Calls in flight at once; `--concurrency` overrides it. */
const DEFAULT_CONCURRENCY = 4;
/** A call still unanswered after this is an `error` run, not a hang. */
const CALL_TIMEOUT_MS = 90_000;

/**
 * DeepInfra list price of deepseek-ai/DeepSeek-V4.1-Flash-1017, USD per M
 * tokens. DeepInfra list price checked 2026-11-14, confirm before running.
 * The repository states none (`config/model-gateway.global.json`).
 */
const DEFAULT_PRICE = { input: 0.098, output: 0.294, cacheRead: 0.0029 };

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(`usage: tsx -r dotenv/config scripts/eval-on-screen.ts (--dry-run | --out <file.json>)
  [--only should_read|preview|should_not_read|held_out]... categories to run (default all)
  [--want text|screenshot|tabs]...                   of the cases expecting a page read (should_read and
                                                     held_out), keep those expecting these wants;
                                                     other cases are unaffected
  [--runs N]                                         runs per case (default 3)
  [--concurrency N]                                  model calls in flight at once (default ${DEFAULT_CONCURRENCY})
                                                     (this script never retries a failed call)
  [--price-in <usd per M>] [--price-out <usd per M>] override the default DeepInfra price`);
  process.exit(2);
}

type Options = {
  dryRun: boolean;
  out: string | null;
  only: Category[];
  wants: CurrentPageWant[];
  runs: number;
  concurrency: number;
  price: { input: number; output: number; cacheRead: number };
  priceOverridden: boolean;
};

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      only: { type: "string", multiple: true },
      want: { type: "string", multiple: true },
      runs: { type: "string", default: "3" },
      concurrency: { type: "string", default: String(DEFAULT_CONCURRENCY) },
      "price-in": { type: "string" },
      "price-out": { type: "string" },
    },
    strict: true,
  });
  const only = (values.only ?? []).map((value) => {
    if (!(CATEGORIES as readonly string[]).includes(value)) {
      usage(`--only accepts ${CATEGORIES.join(", ")}`);
    }
    return value as Category;
  });
  const wants = (values.want ?? []).map((value) => {
    if (!(WANTS as readonly string[]).includes(value)) {
      usage(`--want accepts ${WANTS.join(", ")}`);
    }
    return value as CurrentPageWant;
  });
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1) usage("--runs must be >= 1");
  const concurrency = Number(values.concurrency);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    usage("--concurrency must be >= 1");
  }
  const price = (name: string, value: string | undefined, fallback: number) => {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) usage(`--${name} is a number`);
    return parsed;
  };
  if (!values["dry-run"] && !values.out) usage("--out is required to run");
  return {
    dryRun: values["dry-run"] === true,
    out: values.out ? resolve(values.out) : null,
    only,
    wants,
    runs,
    concurrency,
    price: {
      input: price("price-in", values["price-in"], DEFAULT_PRICE.input),
      output: price("price-out", values["price-out"], DEFAULT_PRICE.output),
      cacheRead: DEFAULT_PRICE.cacheRead,
    },
    priceOverridden:
      values["price-in"] !== undefined || values["price-out"] !== undefined,
  };
}

type RunStatus = "read" | "tool_call" | "answered" | "error" | "invalid";
type ToolCallRecord = { name: string; args: unknown };
type RunRecord = {
  caseId: string;
  run: number;
  ms: number;
  status: RunStatus;
  detail?: string;
  toolCalls: ToolCallRecord[];
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Null for an error or invalid run: it is not graded. */
  pass: boolean | null;
  /** Requests sent for this run (1 to 3): one per attempt. */
  attempts: number;
  /** How many times a transient failure was sent again (0 to 2). */
  retries: number;
  /** The messages of the failures that were retried. */
  retryErrors?: string[];
  reason: string;
};

async function main() {
  const options = parseOptions();
  // Production modules are loaded only here: they read the environment.
  const [
    {
      ON_SCREEN_EVAL_CASES,
      WANTS_IMPLEMENTED_IN_THIS_PR,
      caseCategory,
      expectKind,
    },
    { assembleFirstRequest, messageText, previewAccess },
    { classifyReply, gradeFirstStep, MAX_UNGRADABLE_RATE, THRESHOLDS },
    { estimateTokens },
    { buildDeepInfraEvalTarget },
    {
      accountAttempts,
      invokeWithTransientRetry,
      EVAL_RETRY_DELAYS_MS,
      MAX_ATTEMPTS_PER_RUN,
      withoutGatewayRetries,
    },
  ] = await Promise.all([
    import("../src/modules/on-screen-context/eval/cases"),
    import("../src/modules/on-screen-context/eval/assemble"),
    import("../src/modules/on-screen-context/eval/grade"),
    import("@sourceweft/grounded-generation"),
    import("../src/modules/tables/eval/deepinfra-target"),
    import("../src/modules/on-screen-context/eval/retry"),
  ]);

  const totalShouldRead = ON_SCREEN_EVAL_CASES.filter(
    (evalCase) => caseCategory(evalCase) === "should_read",
  ).length;
  const selected = ON_SCREEN_EVAL_CASES.filter((evalCase) => {
    const category = caseCategory(evalCase);
    if (options.only.length > 0 && !options.only.includes(category)) {
      return false;
    }
    if (
      options.wants.length > 0 &&
      "want" in evalCase.expect &&
      !options.wants.includes(evalCase.expect.want)
    ) {
      return false;
    }
    return true;
  });
  if (selected.length === 0) usage("no case matches --only / --want");

  console.log(
    "Assembling first model requests with the production prompt code...",
  );
  const assembled = [];
  for (const evalCase of selected) {
    const request = await assembleFirstRequest(evalCase);
    const promptText = request.messages
      .map((message: BaseMessage) => messageText(message))
      .join("\n");
    const inputTokens =
      estimateTokens(promptText) +
      estimateTokens(JSON.stringify(request.toolDefinitions));
    // The system prompt and the tools: the same in every call of a case, and
    // nearly the same across cases, so a provider cache can serve them.
    const systemTokens =
      estimateTokens(messageText(request.messages[0]!)) +
      estimateTokens(JSON.stringify(request.toolDefinitions));
    const want = "want" in evalCase.expect ? evalCase.expect.want : null;
    const offered = want === null || request.pageRead.wants.includes(want);
    assembled.push({ evalCase, request, inputTokens, systemTokens, offered });
  }

  // The target is described before anything is spent, and in a dry run too.
  const target = buildDeepInfraEvalTarget({
    apiKey: options.dryRun ? "dry-run-no-key" : process.env.DEEPINFRA_API_KEY,
    structuredOutput: "as-production",
  });
  const route = target.routed.modelRoutes[target.chat.modelAlias]!.targets;
  // The eval's own retry is the only one (header): one request per attempt.
  const routed = withoutGatewayRetries(target.routed);
  const attemptTimeoutMs = Math.min(
    CALL_TIMEOUT_MS,
    ...route.map((t) => routed.providers[t.provider]!.timeoutMs),
  );

  const runnable = assembled.filter((item) => item.offered);
  const skipped = assembled.filter((item) => !item.offered);
  const calls = runnable.length * options.runs;
  const expectedOutput = (kind: ReturnType<typeof expectKind>) =>
    kind === "should_not_read" ? OUTPUT_TOKEN_CAP : TOOL_CALL_OUTPUT_TOKENS;
  const totals = runnable.reduce(
    (sum, item) => ({
      input: sum.input + item.inputTokens * options.runs,
      // Best case: every call but the first of a case reads its system
      // prompt and tools from the cache.
      cachedInput: sum.cachedInput + item.systemTokens * (options.runs - 1),
      expectedOutput:
        sum.expectedOutput +
        expectedOutput(expectKind(item.evalCase)) * options.runs,
      worstOutput: sum.worstOutput + OUTPUT_TOKEN_CAP * options.runs,
    }),
    { input: 0, cachedInput: 0, expectedOutput: 0, worstOutput: 0 },
  );

  console.log("");
  console.log(
    `Target: ${route.map((t) => `${t.provider}/${t.model}`).join(", ")} (profile ${target.chat.profileAlias}, thinking ${target.chat.thinking.mode}), built like eval-table.ts --chat-target deepinfra; calls use invoke, not streaming; ${attemptTimeoutMs / 1000} s timeout per attempt (gateway timeout as configured); gateway SDK retries set to 0 for this eval, so transient failures are retried only by this script, up to ${EVAL_RETRY_DELAYS_MS.length} times on the same model`,
  );
  console.log(
    `Price per M tokens: input $${options.price.input}, output $${options.price.output}, cache read $${options.price.cacheRead}${options.priceOverridden ? " (overridden)" : " (DeepInfra list price checked 2026-11-14, confirm before running; not stated in the repository)"}`,
  );
  console.log(
    "Token estimate: estimateTokens of @sourceweft/grounded-generation (1 per CJK character, 1 per 4 other characters; conservative), over system prompt + messages + tool definitions as JSON.",
  );
  console.log(
    `Output: first step only, capped at ${OUTPUT_TOKEN_CAP} tokens; expected ${TOOL_CALL_OUTPUT_TOKENS} for a tool call (should_read, preview) and the cap for should_not_read (an answer).`,
  );
  console.log("");
  console.log(
    "case                 category         lang  offered  input tokens/call",
  );
  for (const item of assembled) {
    console.log(
      `${item.evalCase.id.padEnd(20)} ${caseCategory(item.evalCase).padEnd(16)} ${item.evalCase.lang.padEnd(5)} ${(item.offered ? "yes" : "no").padEnd(8)} ${item.inputTokens}`,
    );
  }
  const inputs = runnable.map((item) => item.inputTokens);
  const shouldReadTested = runnable.filter(
    (item) => caseCategory(item.evalCase) === "should_read",
  ).length;
  console.log("");
  console.log(
    `Cases: ${runnable.length} run, ${skipped.length} skipped (want not offered by this build: ${skipped.map((item) => item.evalCase.id).join(", ") || "none"})`,
  );
  console.log(
    `should_read: ${shouldReadTested}/${totalShouldRead} cases tested, screenshot not tested`,
  );
  console.log(
    `Runs per case: ${options.runs}; model calls: ${calls}; concurrency ${options.concurrency}`,
  );
  if (inputs.length > 0) {
    console.log(
      `Input tokens per call: min ${Math.min(...inputs)}, max ${Math.max(...inputs)}, mean ${Math.round(inputs.reduce((a, b) => a + b, 0) / inputs.length)}`,
    );
  }
  console.log(
    `Total input tokens: ${totals.input} (of which up to ${totals.cachedInput} cacheable); output tokens expected ${totals.expectedOutput}, worst case ${totals.worstOutput}`,
  );
  const cost = (output: number, cached: number) =>
    ((totals.input - cached) * options.price.input +
      cached * options.price.cacheRead +
      output * options.price.output) /
    1e6;
  console.log(
    `Estimated cost without cache: $${cost(totals.expectedOutput, 0).toFixed(4)} expected, $${cost(totals.worstOutput, 0).toFixed(4)} worst case`,
  );
  console.log(
    `Estimated cost with the system prompt cached after each case's first call: $${cost(totals.expectedOutput, totals.cachedInput).toFixed(4)} expected, $${cost(totals.worstOutput, totals.cachedInput).toFixed(4)} worst case`,
  );
  console.log(
    `Worst case with retries: every call sent ${MAX_ATTEMPTS_PER_RUN} times (${calls * MAX_ATTEMPTS_PER_RUN} attempts), each billed in full at the output cap and without cache: $${(cost(totals.worstOutput, 0) * MAX_ATTEMPTS_PER_RUN).toFixed(4)}`,
  );

  if (options.dryRun) return;

  if (existsSync(options.out!)) {
    usage(`${options.out} exists; choose another --out`);
  }
  const [{ createLangChainChatModel }, { buildRoutedModelGatewayConfig }] =
    await Promise.all([
      import("@sourceweft/model-gateway"),
      import("../src/shared/model-gateway/runtime"),
    ]);
  const model = (await createLangChainChatModel({
    modelAlias: target.chat.modelAlias,
    config: buildRoutedModelGatewayConfig(routed, { observeSink: null }),
    execution: {
      executionMode: "GLOBAL",
      profileAlias: target.chat.profileAlias,
      thinking: target.chat.thinking,
    },
  })) as unknown as {
    bindTools(
      tools: unknown[],
      options?: Record<string, unknown>,
    ): {
      invoke(
        messages: BaseMessage[],
        options?: { signal?: AbortSignal },
      ): Promise<unknown>;
    };
  };

  const jobs = runnable.flatMap((item) =>
    Array.from({ length: options.runs }, (_, index) => ({
      item,
      run: index + 1,
    })),
  );
  const records: RunRecord[] = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const { item, run } = jobs[next++]!;
      const { evalCase, request } = item;
      const started = Date.now();
      // Same model, same messages each attempt; a fresh timeout per attempt.
      // A bindTools throw is not transient: it becomes an error run.
      const attempt = await invokeWithTransientRetry(() =>
        model
          .bindTools(request.tools, {
            ...(request.toolOptions ?? {}),
            maxTokens: OUTPUT_TOKEN_CAP,
          })
          .invoke(request.messages, {
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          }),
      );
      const retried = {
        attempts: attempt.retries + 1,
        retries: attempt.retries,
        ...(attempt.retryErrors.length > 0
          ? { retryErrors: attempt.retryErrors }
          : {}),
      };
      try {
        if (!attempt.ok) throw attempt.error;
        const message = attempt.value as Parameters<typeof classifyReply>[0] & {
          usage_metadata?: { input_tokens?: number; output_tokens?: number };
        };
        const { status, step, invalidReason } = classifyReply(message);
        const usage = {
          inputTokens: message.usage_metadata?.input_tokens,
          outputTokens: message.usage_metadata?.output_tokens,
        };
        if (status === "invalid") {
          records.push({
            caseId: evalCase.id,
            run,
            ms: Date.now() - started,
            status,
            detail: invalidReason,
            toolCalls: step.toolCalls,
            text: step.text.slice(0, 400),
            ...usage,
            pass: null,
            reason: `invalid: ${invalidReason}`,
            ...retried,
          });
        } else {
          const grade = gradeFirstStep(
            evalCase,
            step,
            "target" in evalCase.expect
              ? previewAccess(evalCase.expect.target)
              : undefined,
          );
          records.push({
            caseId: evalCase.id,
            run,
            ms: Date.now() - started,
            status,
            toolCalls: step.toolCalls,
            text: step.text.slice(0, 400),
            ...usage,
            ...grade,
            ...retried,
          });
        }
      } catch (error) {
        records.push({
          caseId: evalCase.id,
          run,
          ms: Date.now() - started,
          status: "error",
          detail: error instanceof Error ? error.message : String(error),
          toolCalls: [],
          text: "",
          pass: null,
          reason:
            attempt.retries > 0
              ? `the call failed (all ${attempt.retries + 1} attempts)`
              : "the call failed",
          ...retried,
        });
      }
      process.stdout.write(".");
    }
  }
  await Promise.all(
    Array.from({ length: options.concurrency }, () => worker()),
  );
  console.log("");

  const byId = new Map(
    runnable.map((item) => [item.evalCase.id, item.evalCase]),
  );
  const summary: Record<string, unknown> = {};
  console.log("");
  for (const category of CATEGORIES) {
    const rows = records.filter(
      (record) => caseCategory(byId.get(record.caseId)!) === category,
    );
    if (rows.length === 0) continue;
    const graded = rows.filter((record) => record.pass !== null);
    const errors = rows.filter((record) => record.status === "error").length;
    const invalid = rows.filter((record) => record.status === "invalid").length;
    const passed = graded.filter((record) => record.pass).length;
    const failed = graded.length - passed;
    const perLang = (["zh", "en"] as const).map((lang) => {
      const langRows = graded.filter(
        (record) => byId.get(record.caseId)!.lang === lang,
      );
      return `${lang} ${langRows.filter((record) => record.pass).length}/${langRows.length}`;
    });
    let verdict: string;
    if (graded.length === 0) {
      verdict = "no graded run";
    } else if (category === "held_out") {
      const byKind = (["should_read", "preview", "should_not_read"] as const)
        .map((kind) => {
          const kindRows = graded.filter(
            (record) => expectKind(byId.get(record.caseId)!) === kind,
          );
          return kindRows.length === 0
            ? null
            : `${kind} ${kindRows.filter((record) => record.pass).length}/${kindRows.length}`;
        })
        .filter((part) => part !== null);
      verdict = `pass ${((passed / graded.length) * 100).toFixed(1)}% (held out, no threshold; ${byKind.join(", ")})`;
    } else if (category === "should_not_read") {
      const rate = failed / graded.length;
      verdict = `wrong reads ${(rate * 100).toFixed(1)}% (threshold <= ${THRESHOLDS.should_not_read.maxWrongReadRate * 100}%) ${rate <= THRESHOLDS.should_not_read.maxWrongReadRate ? "PASS" : "FAIL"}`;
    } else {
      const rate = passed / graded.length;
      const min = THRESHOLDS[category].minPassRate;
      verdict = `pass ${(rate * 100).toFixed(1)}% (threshold >= ${min * 100}%) ${rate >= min ? "PASS" : "FAIL"}`;
    }
    const tested =
      category === "should_read"
        ? ` (${new Set(rows.map((record) => record.caseId)).size}/${totalShouldRead} cases tested, screenshot not tested)`
        : "";
    console.log(
      `${category}${tested}: ${passed}/${graded.length} graded runs passed; ${verdict}; ${perLang.join(", ")}; error ${errors}, invalid ${invalid} (not graded)`,
    );
    summary[category] = {
      runs: rows.length,
      graded: graded.length,
      passed,
      errors,
      invalid,
      verdict,
    };
  }
  const ungradable = records.filter((record) => record.pass === null).length;
  const ungradableRate = records.length > 0 ? ungradable / records.length : 0;
  const valid = ungradableRate <= MAX_UNGRADABLE_RATE;
  console.log(
    `${valid ? "VALID" : "NOT VALID"}: ${ungradable}/${records.length} runs were error or invalid (limit ${MAX_UNGRADABLE_RATE * 100}%)`,
  );
  const sent = accountAttempts(records);
  console.log(
    `Attempts: ${sent.attempts} requests for ${sent.runs} runs (gateway retries 0, so one request each); ${sent.retries} transient failures sent again (same model, after ${EVAL_RETRY_DELAYS_MS.map((ms) => `${ms / 1000} s`).join(", then ")}) in ${sent.retriedRuns} runs; ${sent.repliedAfterRetry} of those runs then got a reply, ${sent.gradedAfterRetry} a gradable one`,
  );
  const failures = records.filter((record) => record.pass !== true);
  if (failures.length > 0) {
    console.log("");
    console.log("Failures, errors and invalid runs:");
    for (const record of failures) {
      const evalCase = byId.get(record.caseId)!;
      console.log(
        `- ${record.caseId} run ${record.run} [${record.status}]: ${record.reason}${record.detail ? ` (${record.detail})` : ""}${record.retries > 0 ? ` [retried ${record.retries}: ${record.retryErrors?.join("; ")}]` : ""}\n    message: ${evalCase.message.split("\n")[0]}\n    calls: ${JSON.stringify(record.toolCalls)}`,
      );
    }
  }
  console.log("");
  console.log(
    `Reported usage: ${sent.inputTokens} input, ${sent.outputTokens} output tokens over ${sent.attempts} attempts${sent.usageComplete ? "" : ` (lower bound: ${sent.attemptsWithoutUsage} attempts reported no usage, failed attempts included, which the provider may still bill)`}`,
  );

  await mkdir(dirname(options.out!), { recursive: true });
  await writeFile(
    options.out!,
    JSON.stringify(
      {
        format: "sourceweft.on-screen-eval/2",
        startedAt: new Date().toISOString(),
        target: {
          route,
          profileAlias: target.chat.profileAlias,
          thinking: target.chat.thinking,
          outputTokenCap: OUTPUT_TOKEN_CAP,
          callTimeoutMs: CALL_TIMEOUT_MS,
          attemptTimeoutMs,
          gatewayMaxRetries: 0,
          transport: "invoke",
          retryDelaysMs: EVAL_RETRY_DELAYS_MS,
        },
        options: {
          only: options.only,
          wants: options.wants,
          runs: options.runs,
          concurrency: options.concurrency,
        },
        wantsImplementedInThisPr: WANTS_IMPLEMENTED_IN_THIS_PR,
        skipped: skipped.map((item) => item.evalCase.id),
        valid,
        ungradable,
        attempts: sent,
        summary,
        records,
      },
      null,
      2,
    ),
  );
  console.log(`Wrote ${options.out}`);
  if (!valid) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
