/**
 * On-screen judgement evaluation (#793, design section 9, plan Task 9): does
 * the chat agent read the page beside the side panel (`read_current_page`,
 * with the right `want`) when it should, use the preview open in the web app
 * when that is what the question is about, and leave the page alone otherwise?
 *
 *   pnpm --filter @sourceweft/backend exec tsx -r dotenv/config \
 *     scripts/eval-on-screen.ts --out <file.json> \
 *     [--only should_read|preview|should_not_read ...] [--want text ...] \
 *     [--runs 3] [--price-in <usd per M>] [--price-out <usd per M>]
 *
 *   --dry-run builds every prompt and prints the call count, the input tokens
 *   of each call and the cost estimate. It makes no model call and needs no
 *   credential (the backend configuration still has to load).
 *
 * Each case's first model request is assembled by the production prompt code
 * (`src/modules/on-screen-context/eval/assemble.ts` says which parts and what
 * is replaced), then sent once per run to the production chat model and only
 * the first step is recorded: which tools it called, with which arguments. No
 * tool runs and nothing is written to the database.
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

const CATEGORIES = ["should_read", "preview", "should_not_read"] as const;
type Category = (typeof CATEGORIES)[number];
const WANTS = ["text", "screenshot", "tabs"] as const;

/** First step only: a tool call is short, an answer is cut here. */
const OUTPUT_TOKEN_CAP = 512;
/** Expected output of a first step that is a tool call (call + reason). */
const TOOL_CALL_OUTPUT_TOKENS = 100;
const CONCURRENCY = 4;

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(`usage: tsx -r dotenv/config scripts/eval-on-screen.ts (--dry-run | --out <file.json>)
  [--only should_read|preview|should_not_read]... [--want text|screenshot|tabs]...
  [--runs N] [--price-in <usd per M input tokens>] [--price-out <usd per M output tokens>]`);
  process.exit(2);
}

type Options = {
  dryRun: boolean;
  out: string | null;
  only: Category[];
  wants: CurrentPageWant[];
  runs: number;
  priceIn: number | null;
  priceOut: number | null;
};

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      only: { type: "string", multiple: true },
      want: { type: "string", multiple: true },
      runs: { type: "string", default: "3" },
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
  const price = (name: string, value: string | undefined) => {
    if (value === undefined) return null;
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
    priceIn: price("price-in", values["price-in"]),
    priceOut: price("price-out", values["price-out"]),
  };
}

type ToolCallRecord = { name: string; args: unknown };
type RunRecord = {
  caseId: string;
  run: number;
  ms: number;
  ok: boolean;
  error?: string;
  toolCalls: ToolCallRecord[];
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  pass: boolean;
  reason: string;
};

async function main() {
  const options = parseOptions();
  // Production modules are loaded only here: they read the environment.
  const [
    { ON_SCREEN_EVAL_CASES, WANTS_IMPLEMENTED_IN_THIS_PR, caseCategory },
    { assembleFirstRequest, messageText, targetReferences },
    { gradeFirstStep, THRESHOLDS },
    { estimateTokens },
    { buildDeepInfraEvalTarget },
  ] = await Promise.all([
    import("../src/modules/on-screen-context/eval/cases"),
    import("../src/modules/on-screen-context/eval/assemble"),
    import("../src/modules/on-screen-context/eval/grade"),
    import("@sourceweft/grounded-generation"),
    import("../src/modules/tables/eval/deepinfra-target"),
  ]);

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
    const want = "want" in evalCase.expect ? evalCase.expect.want : null;
    const offered = want === null || request.pageRead.wants.includes(want);
    assembled.push({ evalCase, request, inputTokens, offered });
  }

  // The target is described before anything is spent, and in a dry run too.
  const target = buildDeepInfraEvalTarget({
    apiKey: options.dryRun ? "dry-run-no-key" : process.env.DEEPINFRA_API_KEY,
    structuredOutput: "as-production",
  });
  const route = target.routed.modelRoutes[target.chat.modelAlias]!.targets;

  const runnable = assembled.filter((item) => item.offered);
  const skipped = assembled.filter((item) => !item.offered);
  const calls = runnable.length * options.runs;
  const expectedOutput = (category: Category) =>
    category === "should_not_read" ? OUTPUT_TOKEN_CAP : TOOL_CALL_OUTPUT_TOKENS;
  const totals = runnable.reduce(
    (sum, item) => ({
      input: sum.input + item.inputTokens * options.runs,
      expectedOutput:
        sum.expectedOutput +
        expectedOutput(caseCategory(item.evalCase)) * options.runs,
      worstOutput: sum.worstOutput + OUTPUT_TOKEN_CAP * options.runs,
    }),
    { input: 0, expectedOutput: 0, worstOutput: 0 },
  );

  console.log("");
  console.log(
    `Target: ${route.map((t) => `${t.provider}/${t.model}`).join(", ")} (profile ${target.chat.profileAlias}, thinking ${target.chat.thinking.mode}), built like eval-table.ts --chat-target deepinfra`,
  );
  console.log(
    "Price per M tokens: not stated in the repository (apps/backend/config/model-gateway.global.json has no price for this model; deepinfra-target.ts reads none)." +
      (options.priceIn !== null && options.priceOut !== null
        ? ` Using --price-in ${options.priceIn} / --price-out ${options.priceOut} USD.`
        : " Pass --price-in / --price-out for a USD estimate."),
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
  console.log("");
  console.log(
    `Cases: ${runnable.length} run, ${skipped.length} skipped (want not offered by this build: ${skipped.map((item) => item.evalCase.id).join(", ") || "none"})`,
  );
  console.log(`Runs per case: ${options.runs}; model calls: ${calls}`);
  if (inputs.length > 0) {
    console.log(
      `Input tokens per call: min ${Math.min(...inputs)}, max ${Math.max(...inputs)}, mean ${Math.round(inputs.reduce((a, b) => a + b, 0) / inputs.length)}`,
    );
  }
  console.log(
    `Total input tokens: ${totals.input}; output tokens expected ${totals.expectedOutput}, worst case ${totals.worstOutput}`,
  );
  if (options.priceIn !== null && options.priceOut !== null) {
    const cost = (output: number) =>
      (totals.input * options.priceIn!) / 1e6 +
      (output * options.priceOut!) / 1e6;
    console.log(
      `Estimated cost: $${cost(totals.expectedOutput).toFixed(4)} expected, $${cost(totals.worstOutput).toFixed(4)} worst case (no prompt-cache discount assumed)`,
    );
  } else {
    console.log("Estimated cost: unknown (price unknown)");
  }

  if (options.dryRun) return;

  if (existsSync(options.out!))
    usage(`${options.out} exists; choose another --out`);
  const [{ createLangChainChatModel }, { buildRoutedModelGatewayConfig }] =
    await Promise.all([
      import("@sourceweft/model-gateway"),
      import("../src/shared/model-gateway/runtime"),
    ]);
  const model = (await createLangChainChatModel({
    modelAlias: target.chat.modelAlias,
    config: buildRoutedModelGatewayConfig(target.routed, { observeSink: null }),
    execution: {
      executionMode: "GLOBAL",
      profileAlias: target.chat.profileAlias,
      thinking: target.chat.thinking,
    },
  })) as unknown as {
    bindTools(
      tools: unknown[],
      options?: Record<string, unknown>,
    ): { invoke(messages: BaseMessage[]): Promise<unknown> };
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
      const references =
        "target" in evalCase.expect
          ? targetReferences(evalCase.expect.target)
          : [];
      try {
        const bound = model.bindTools(request.tools, {
          ...(request.toolOptions ?? {}),
          maxTokens: OUTPUT_TOKEN_CAP,
        });
        const message = (await bound.invoke(request.messages)) as {
          tool_calls?: { name: string; args: unknown }[];
          content?: unknown;
          usage_metadata?: { input_tokens?: number; output_tokens?: number };
        };
        const toolCalls = (message.tool_calls ?? []).map((call) => ({
          name: call.name,
          args: call.args,
        }));
        const text =
          typeof message.content === "string"
            ? message.content
            : JSON.stringify(message.content ?? "");
        const grade = gradeFirstStep(evalCase, { toolCalls, text }, references);
        records.push({
          caseId: evalCase.id,
          run,
          ms: Date.now() - started,
          ok: true,
          toolCalls,
          text: text.slice(0, 400),
          inputTokens: message.usage_metadata?.input_tokens,
          outputTokens: message.usage_metadata?.output_tokens,
          ...grade,
        });
      } catch (error) {
        records.push({
          caseId: evalCase.id,
          run,
          ms: Date.now() - started,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          toolCalls: [],
          text: "",
          pass: false,
          reason: "the call failed",
        });
      }
      process.stdout.write(".");
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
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
    const passed = rows.filter((record) => record.pass).length;
    const failed = rows.length - passed;
    const perLang = (["zh", "en"] as const).map((lang) => {
      const langRows = rows.filter(
        (record) => byId.get(record.caseId)!.lang === lang,
      );
      return `${lang} ${langRows.filter((record) => record.pass).length}/${langRows.length}`;
    });
    let verdict: string;
    if (category === "should_not_read") {
      const rate = failed / rows.length;
      verdict = `wrong reads ${(rate * 100).toFixed(1)}% (threshold <= ${THRESHOLDS.should_not_read.maxWrongReadRate * 100}%) ${rate <= THRESHOLDS.should_not_read.maxWrongReadRate ? "PASS" : "FAIL"}`;
    } else {
      const rate = passed / rows.length;
      const min = THRESHOLDS[category].minPassRate;
      verdict = `pass ${(rate * 100).toFixed(1)}% (threshold >= ${min * 100}%) ${rate >= min ? "PASS" : "FAIL"}`;
    }
    console.log(
      `${category}: ${passed}/${rows.length} runs passed; ${verdict}; ${perLang.join(", ")}`,
    );
    summary[category] = { runs: rows.length, passed, verdict };
  }
  const failures = records.filter((record) => !record.pass);
  if (failures.length > 0) {
    console.log("");
    console.log("Failures:");
    for (const record of failures) {
      const evalCase = byId.get(record.caseId)!;
      console.log(
        `- ${record.caseId} run ${record.run}: ${record.reason}${record.error ? ` (${record.error})` : ""}\n    message: ${evalCase.message.split("\n")[0]}\n    calls: ${JSON.stringify(record.toolCalls)}`,
      );
    }
  }
  const usageKnown = records.every(
    (record) => record.inputTokens !== undefined,
  );
  const usedIn = records.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0);
  const usedOut = records.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0);
  console.log("");
  console.log(
    `Reported usage: ${usedIn} input, ${usedOut} output tokens${usageKnown ? "" : " (some calls reported none)"}`,
  );

  await mkdir(dirname(options.out!), { recursive: true });
  await writeFile(
    options.out!,
    JSON.stringify(
      {
        format: "sourceweft.on-screen-eval/1",
        startedAt: new Date().toISOString(),
        target: {
          route,
          profileAlias: target.chat.profileAlias,
          thinking: target.chat.thinking,
          outputTokenCap: OUTPUT_TOKEN_CAP,
        },
        options: {
          only: options.only,
          wants: options.wants,
          runs: options.runs,
        },
        wantsImplementedInThisPr: WANTS_IMPLEMENTED_IN_THIS_PR,
        skipped: skipped.map((item) => item.evalCase.id),
        summary,
        records,
      },
      null,
      2,
    ),
  );
  console.log(`Wrote ${options.out}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
