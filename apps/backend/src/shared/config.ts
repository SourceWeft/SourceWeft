import "dotenv/config";

import { createPrivateKey, type KeyObject } from "node:crypto";
import { chromeExtensionOrigin } from "@sourceweft/contracts/extension-origin";
import { parseBooleanEnv as parseBoolean, parseStrictBooleanEnv } from "./env";
import { resolveIndexNowSettings } from "./indexnow-settings";
import { parseAllowedInternalOrigins } from "./security/endpoint-policy";

type AlertLevel = "warn" | "error" | "critical";

function parseBoundedIntegerEnv(input: {
  name: string;
  fallback: number;
  min: number;
  max: number;
}) {
  const value = process.env[input.name];
  if (value === undefined) return input.fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < input.min || parsed > input.max) {
    throw new Error(
      `${input.name} must be an integer between ${input.min} and ${input.max}.`,
    );
  }
  return parsed;
}

function parseAgentMaxSteps() {
  const name = "SOURCEWEFT_AGENT_MAX_STEPS";
  for (const retired of [
    "SOURCEWEFT_AGENT_TOOL_CALL_RUN_LIMIT",
    "SOURCEWEFT_AGENT_TOOL_CALL_THREAD_LIMIT",
  ]) {
    if (process.env[retired] !== undefined) {
      throw new Error(
        `${retired} is no longer supported. Remove it and configure ${name} instead; tool-call counts and agent steps are different units.`,
      );
    }
  }
  return parseAgentStepCount(name, 400);
}

function parseAgentStepCount(name: string, fallback: number) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = raw.trim();
  const parsed = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be a positive decimal safe integer.`);
  }
  return parsed;
}

// Run-level wall clock (M3): a durable run enters bounded closing after
// `workingWallClockMs` and the tool-free finalization after a further
// `closingWallClockMs`, measured from the run's start. Deployment literals,
// deliberately not environment variables; the clock restarts per durable run.
const AGENT_WORKING_WALL_CLOCK_MS = 45 * 60_000;
const AGENT_CLOSING_WALL_CLOCK_MS = 10 * 60_000;

function agentWallClockMs(name: string, value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return value;
}

function parseAgentStepBudget() {
  const maxSteps = parseAgentMaxSteps();
  const closingSteps = parseAgentStepCount(
    "SOURCEWEFT_AGENT_CLOSING_STEPS",
    40,
  );
  if (!Number.isSafeInteger(maxSteps + closingSteps)) {
    throw new Error(
      "SOURCEWEFT_AGENT_MAX_STEPS + SOURCEWEFT_AGENT_CLOSING_STEPS must be a safe integer.",
    );
  }
  return {
    maxSteps,
    closingSteps,
    workingWallClockMs: agentWallClockMs(
      "chat.agent.workingWallClockMs",
      AGENT_WORKING_WALL_CLOCK_MS,
    ),
    closingWallClockMs: agentWallClockMs(
      "chat.agent.closingWallClockMs",
      AGENT_CLOSING_WALL_CLOCK_MS,
    ),
  };
}

function parsePositiveNumber(value: string | undefined, fallback: number) {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

const pdf2MarkdownOutputs = new Set(["markdown", "json", "all"]);

function parseCsv(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** SYSTEM_MODEL_PROVIDER_ONLY: blank means no restriction. */
function parseProviderOnly(value: string | undefined): string[] {
  if (!value?.trim()) {
    return [];
  }
  return value.split(",").map((item) => item.trim());
}

/**
 * Confidential OAuth clients for MCP providers that don't support Dynamic Client
 * Registration (e.g. Stripe, GitHub). Parsed from a JSON array of
 * { issuer, clientId, clientSecret } and keyed by the issuer's origin, so a
 * configured client is only ever matched to — and sent to — its own
 * authorization server. Malformed entries are skipped.
 */
function parseOAuthClients(
  value: string | undefined,
): Record<string, { clientId: string; clientSecret?: string }> {
  if (!value?.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  if (!Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, { clientId: string; clientSecret?: string }> = {};
  for (const entry of parsed) {
    const issuer = typeof entry?.issuer === "string" ? entry.issuer : null;
    const clientId =
      typeof entry?.clientId === "string" ? entry.clientId : null;
    if (!issuer || !clientId) {
      continue;
    }
    try {
      const origin = new URL(issuer).origin;
      out[origin] = {
        clientId,
        clientSecret:
          typeof entry?.clientSecret === "string"
            ? entry.clientSecret
            : undefined,
      };
    } catch {
      // Skip an entry whose issuer is not a valid URL.
    }
  }
  return out;
}

function parseAlertLevel(value: string | undefined, fallback: AlertLevel) {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (
    normalized === "warn" ||
    normalized === "error" ||
    normalized === "critical"
  ) {
    return normalized;
  }

  return fallback;
}

function parseDocumentOption<T extends string>(
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (allowed.includes(normalized as T)) return normalized as T;
  throw new Error(`${name} must be one of: ${allowed.join(", ")}.`);
}

// Reject retired routes explicitly instead of silently changing deployments.
function assertDocumentParsingMigration() {
  const provider = process.env.DOCUMENT_PARSE_PROVIDER?.trim().toLowerCase();
  if (provider && provider !== "anydoc") {
    throw new Error(
      "DOCUMENT_PARSE_PROVIDER no longer selects a parser. Remove it: AnyDoc handles documents; configure DOCUMENT_PARSE_OCR_ENABLED and DOCUMENT_PARSE_OCR_PROVIDER for OCR.",
    );
  }
  const strategy = process.env.DOCUMENT_PARSE_STRATEGY?.trim().toLowerCase();
  if (strategy && strategy !== "explicit") {
    throw new Error(
      "DOCUMENT_PARSE_STRATEGY no longer selects a routing strategy. Remove it: AnyDoc handles documents and only needsOcr enters the explicitly enabled OCR branch.",
    );
  }
}

/**
 * Which upload path the API offers clients.
 *
 * `proxy` is the default because it is the one that works against any
 * S3-compatible store with no store-side setup at all. `direct` hands the
 * browser a presigned PUT, which is faster and keeps the file out of the API
 * process, but a browser cannot use it unless the bucket carries a CORS policy
 * — a step a self-hosted or single-user deployment should never be forced into.
 */
const sourceUploadModes = new Set(["proxy", "direct"]);

function parseSourceUploadMode(value: string | undefined): "proxy" | "direct" {
  const normalized = value?.trim().toLowerCase();
  return normalized && sourceUploadModes.has(normalized)
    ? (normalized as "proxy" | "direct")
    : "proxy";
}

function parsePdf2MarkdownOutput(value: string | undefined, fallback: string) {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  return pdf2MarkdownOutputs.has(normalized) ? normalized : fallback;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function requireEnvInProduction(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  if (value) {
    return value;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `Missing required environment variable in production: ${name}`,
    );
  }

  return fallback;
}

function stripTrailingSlash(value: string) {
  return value.replace(/\/$/, "");
}

const APPLE_KEY_VARIABLES = [
  "AUTH_APPLE_TEAM_ID",
  "AUTH_APPLE_KEY_ID",
  "AUTH_APPLE_PRIVATE_KEY",
] as const;

/**
 * Sign in with Apple settings. The bundle id turns on native sign-in in the iOS
 * app; the Services ID turns on the web redirect flow (the web sign-in page,
 * which the desktop app also uses). Either one needs the team id, key id and
 * private key: the Sign in with Apple key the backend signs its client_secret
 * with, which it needs to obtain refresh tokens and to revoke them when the
 * account is deleted (App Store guideline 5.1.1(v)). Apple sign-in without
 * revocation is not allowed, so a client id without the key, or key variables
 * without a client id, fail configuration loading.
 */
function resolveAppleSignIn() {
  const appBundleId = process.env.AUTH_APPLE_APP_BUNDLE_ID?.trim() || "";
  const servicesId = process.env.AUTH_APPLE_SERVICES_ID?.trim() || "";
  const teamId = process.env.AUTH_APPLE_TEAM_ID?.trim() || "";
  const keyId = process.env.AUTH_APPLE_KEY_ID?.trim() || "";
  // Env editors often store a PEM on one line with literal "\n" sequences.
  const privateKey = (process.env.AUTH_APPLE_PRIVATE_KEY ?? "")
    .replace(/\\n/g, "\n")
    .trim();
  const values = {
    AUTH_APPLE_TEAM_ID: teamId,
    AUTH_APPLE_KEY_ID: keyId,
    AUTH_APPLE_PRIVATE_KEY: privateKey,
  };

  if (!appBundleId && !servicesId) {
    const set = APPLE_KEY_VARIABLES.filter((name) => values[name]);
    if (set.length > 0) {
      throw new Error(
        `${set.join(", ")} set without AUTH_APPLE_APP_BUNDLE_ID or AUTH_APPLE_SERVICES_ID. Set the bundle id (iOS app) or the Services ID (web) to turn Sign in with Apple on, or remove these variables.`,
      );
    }
    return { appBundleId, servicesId, teamId, keyId, privateKey };
  }

  if (servicesId && servicesId === appBundleId) {
    throw new Error(
      "AUTH_APPLE_SERVICES_ID must be the web Services ID, not the iOS app's bundle id.",
    );
  }

  const missing = APPLE_KEY_VARIABLES.filter((name) => !values[name]);
  if (missing.length > 0) {
    const setClients = [
      appBundleId ? "AUTH_APPLE_APP_BUNDLE_ID" : "",
      servicesId ? "AUTH_APPLE_SERVICES_ID" : "",
    ].filter(Boolean);
    throw new Error(
      `${setClients.join(" and ")} ${setClients.length === 1 ? "is" : "are"} set but ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing. Sign in with Apple needs the Sign in with Apple key to revoke tokens when an account is deleted.`,
    );
  }

  let key: KeyObject;
  try {
    key = createPrivateKey(privateKey);
  } catch {
    throw new Error(
      "AUTH_APPLE_PRIVATE_KEY is not a readable private key. Paste the whole .p8 file, including the BEGIN and END lines.",
    );
  }
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error(
      "AUTH_APPLE_PRIVATE_KEY must be a Sign in with Apple key (an EC P-256 .p8 key).",
    );
  }

  return { appBundleId, servicesId, teamId, keyId, privateKey };
}

function parsePositiveInteger(value: string | undefined, fallback: number) {
  const parsed = parsePositiveNumber(value, fallback);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function isValidExtensionId(value: string) {
  return /^[a-z]{32}$/.test(value);
}

function resolveExtensionId() {
  const explicitId = process.env.AUTH_EXTENSION_ID?.trim().toLowerCase();
  if (explicitId && isValidExtensionId(explicitId)) {
    return explicitId;
  }

  const redirectUri = process.env.AUTH_EXTENSION_REDIRECT_URI?.trim();
  if (!redirectUri) {
    return null;
  }

  try {
    const url = new URL(redirectUri);
    const match = url.hostname.match(/^([a-z]{32})\.chromiumapp\.org$/);
    if (match?.[1] && isValidExtensionId(match[1])) {
      return match[1];
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Origins allowed to frame the artifact bytes this API serves: the web app, and
 * the browser extension when one is configured, because `frame-ancestors`
 * checks every ancestor and the extension's side panel frames the web app.
 */
function resolveArtifactFrameOrigins() {
  const extensionOrigin = chromeExtensionOrigin(resolveExtensionId());
  return [resolveWebBaseUrl(), ...(extensionOrigin ? [extensionOrigin] : [])];
}

function resolveExtensionOrigins() {
  const extensionId = resolveExtensionId();
  if (!extensionId) {
    return [];
  }

  return [
    `chrome-extension://${extensionId}`,
    `https://${extensionId}.chromiumapp.org`,
  ];
}

function resolveExtensionRedirectUri() {
  const configured = process.env.AUTH_EXTENSION_REDIRECT_URI?.trim();
  if (configured) {
    return configured;
  }

  const extensionId = resolveExtensionId();
  if (extensionId) {
    return `https://${extensionId}.chromiumapp.org/provider_cb`;
  }

  return "https://<extension-id>.chromiumapp.org/provider_cb";
}

function resolveApiBaseUrl() {
  const configured = (
    process.env.PUBLIC_API_BASE_URL || process.env.NEXT_PUBLIC_API_BASE_URL
  )?.trim();
  if (configured) {
    return stripTrailingSlash(configured);
  }

  return "http://localhost:3001";
}

function resolveWebBaseUrl() {
  const configured = (
    process.env.PUBLIC_WEB_BASE_URL || process.env.NEXT_PUBLIC_WEB_BASE_URL
  )?.trim();
  if (configured) {
    return stripTrailingSlash(configured);
  }

  return "http://localhost:3000";
}

function resolveTrustedOrigins() {
  const configured = parseCsv(process.env.BETTER_AUTH_TRUSTED_ORIGINS);
  const defaults = [
    resolveApiBaseUrl(),
    resolveWebBaseUrl(),
    ...resolveExtensionOrigins(),
  ];

  return Array.from(new Set([...defaults, ...configured]));
}

function resolveAuthErrorUrl() {
  const configured = process.env.BETTER_AUTH_ERROR_URL?.trim();
  if (configured) {
    return configured;
  }

  return `${resolveWebBaseUrl()}/auth/error`;
}

function resolvePasskeyOrigin() {
  const configured = process.env.AUTH_PASSKEY_ORIGIN?.trim();
  if (configured) {
    return configured;
  }

  return resolveWebBaseUrl();
}

const queueName = process.env.JOB_QUEUE_NAME || "sourceweft-jobs";
const agentInterpreterLimits = {
  executionTimeoutMs: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_EXECUTION_TIMEOUT_MS",
    fallback: 3_000,
    min: 100,
    max: 5_000,
  }),
  memoryLimitBytes: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MEMORY_LIMIT_BYTES",
    fallback: 32 * 1024 * 1024,
    min: 8 * 1024 * 1024,
    max: 64 * 1024 * 1024,
  }),
  maxStackSizeBytes: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_STACK_SIZE_BYTES",
    fallback: 320 * 1024,
    min: 64 * 1024,
    max: 512 * 1024,
  }),
  maxResultChars: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_RESULT_CHARS",
    fallback: 2_000,
    min: 256,
    max: 8_000,
  }),
  maxPtcCallsPerEval: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_PTC_CALLS_PER_EVAL",
    fallback: 8,
    min: 1,
    max: 16,
  }),
  maxPtcCallsPerTurn: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_PTC_CALLS_PER_TURN",
    fallback: 24,
    min: 1,
    max: 64,
  }),
  maxEvalsPerTurn: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_EVALS_PER_TURN",
    fallback: 6,
    min: 1,
    max: 12,
  }),
  maxConcurrentEvals: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_CONCURRENT_EVALS",
    fallback: 4,
    min: 1,
    max: 8,
  }),
  maxConcurrentPtcPerTurn: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_CONCURRENT_PTC_PER_TURN",
    fallback: 4,
    min: 1,
    max: 8,
  }),
  evalQueueTimeoutMs: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_EVAL_QUEUE_TIMEOUT_MS",
    fallback: 1_000,
    min: 100,
    max: 5_000,
  }),
  ptcCallTimeoutMs: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_PTC_CALL_TIMEOUT_MS",
    fallback: 5_000,
    min: 100,
    max: 10_000,
  }),
  maxCodeChars: parseBoundedIntegerEnv({
    name: "SOURCEWEFT_AGENT_INTERPRETER_MAX_CODE_CHARS",
    fallback: 20_000,
    min: 1_000,
    max: 50_000,
  }),
};

if (
  agentInterpreterLimits.maxPtcCallsPerTurn <
  agentInterpreterLimits.maxPtcCallsPerEval
) {
  throw new Error(
    "SOURCEWEFT_AGENT_INTERPRETER_MAX_PTC_CALLS_PER_TURN must be greater than or equal to SOURCEWEFT_AGENT_INTERPRETER_MAX_PTC_CALLS_PER_EVAL.",
  );
}

assertDocumentParsingMigration();

const appleSignIn = resolveAppleSignIn();

export const config = {
  apiHost: process.env.BACKEND_API_HOST || "0.0.0.0",
  apiPort: Number(process.env.PORT || process.env.BACKEND_API_PORT || 3001),
  apiPerformance: {
    largeResponseThresholdBytes: parsePositiveNumber(
      process.env.BACKEND_API_LARGE_RESPONSE_THRESHOLD_BYTES,
      512 * 1024,
    ),
    slowRequestThresholdMs: parsePositiveNumber(
      process.env.BACKEND_API_SLOW_REQUEST_THRESHOLD_MS,
      1000,
    ),
  },
  databaseUrl: requireEnvInProduction(
    "DATABASE_URL",
    "postgres://postgres:postgres@127.0.0.1:5432/sourceweft",
  ),
  redisUrl: requireEnvInProduction("REDIS_URL", "redis://127.0.0.1:6379"),
  queueName,
  deliverablesQueueName: `${queueName}-deliverables`,
  // Community-skill ingest runs on its own queue so a large repository import
  // never competes with chat turns or deliverable renders for a worker slot.
  skillIngestWorkerConcurrency: parseBoundedIntegerEnv({
    name: "SKILL_INGEST_WORKER_CONCURRENCY",
    fallback: 2,
    min: 1,
    max: 32,
  }),
  skillIngestQueueName: `${queueName}-skill-ingest`,
  deliverablesWorkerConcurrency: parsePositiveInteger(
    process.env.DELIVERABLE_WORKER_CONCURRENCY,
    1,
  ),
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY || 2),
  // Max time to wait for running jobs after a stop signal is received.
  // Must be shorter than the platform's stop grace period.
  workerShutdownDrainSeconds: parseBoundedIntegerEnv({
    name: "WORKER_SHUTDOWN_DRAIN_SECONDS",
    fallback: 5,
    min: 1,
    max: 86_400,
  }),
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS || 60000),
  chat: {
    defaultModelAlias:
      process.env.CHAT_DEFAULT_MODEL_ALIAS?.trim() || "chat-default",
    toolApprovalTtlMs: parsePositiveNumber(
      process.env.CHAT_TOOL_APPROVAL_TTL_MS,
      30 * 60 * 1000,
    ),
    agent: {
      defaultContextLength: 32_768,
      maxReservedOutputTokens: 8_192,
      maxGrepRecallTopK: 300,
      maxReadOutputChars: 80_000,
      ...parseAgentStepBudget(),
      interpreter: {
        enabled: parseStrictBooleanEnv(
          "SOURCEWEFT_AGENT_INTERPRETER_ENABLED",
          false,
        ),
        limits: agentInterpreterLimits,
      },
      // Proactive clarifying questions (Claude-Code-style `askUser`). On by
      // default; the askUser middleware is added to the root and sub-agent
      // graphs. Set SOURCEWEFT_AGENT_ASK_USER_ENABLED=false (or 0) to disable.
      // See docs/architecture/proactive-ask-user.md.
      askUserEnabled: parseBoolean(
        process.env.SOURCEWEFT_AGENT_ASK_USER_ENABLED,
        true,
      ),
    },
  },
  sandbox: {
    enabled: parseBoolean(process.env.SOURCEWEFT_SANDBOX_ENABLED, false),
    toolApprovalEnabled: parseBoolean(
      process.env.SOURCEWEFT_SANDBOX_TOOL_APPROVAL_ENABLED,
      false,
    ),
    provider: process.env.SOURCEWEFT_SANDBOX_PROVIDER || "daytona",
    ttlSeconds: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_TTL_SECONDS,
      3600,
    ),
    // Timeout for commands issued inside a conversational turn. The command
    // text there comes from the model, so this is the limit that stops one
    // runaway command from holding a sandbox; raise it and every model-issued
    // command gets the longer hold.
    commandTimeoutMs: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_COMMAND_TIMEOUT_MS,
      120000,
    ),
    // Timeout for deterministic host-issued batch work (installs, type checks,
    // renders). 8 minutes because that is the longest per-stage budget any
    // deliverable pipeline declares today: a command allowed to outrun the
    // stage containing it can only wedge that stage.
    batchCommandTimeoutMs: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_BATCH_COMMAND_TIMEOUT_MS,
      480000,
    ),
    // Absolute cap every command budget is clamped to. 10 minutes: comfortably
    // above the longest host stage above, and far below the sandbox TTL
    // (`ttlSeconds`, 1h) so no command can outlive the sandbox it runs in. This
    // exists so a mis-set budget env var cannot pin a sandbox indefinitely.
    maxCommandTimeoutMs: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_COMMAND_TIMEOUT_MS,
      600000,
    ),
    maxOutputChars: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_OUTPUT_CHARS,
      80000,
    ),
    maxPrepareFileBytes: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_PREPARE_FILE_BYTES,
      10 * 1024 * 1024,
    ),
    maxPrepareTotalBytes: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_PREPARE_TOTAL_BYTES,
      25 * 1024 * 1024,
    ),
    maxCollectFileBytes: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_COLLECT_FILE_BYTES,
      25 * 1024 * 1024,
    ),
    maxCollectTotalBytes: parsePositiveInteger(
      process.env.SOURCEWEFT_SANDBOX_MAX_COLLECT_TOTAL_BYTES,
      50 * 1024 * 1024,
    ),
    // No per-provider block lives here. Which provider a deployment runs on is
    // `provider` above — an opaque id the host matches against whatever
    // capabilities declare `sandbox_provider` — and every setting a particular
    // provider needs is read by that provider's own capability package. A
    // `daytona: { apiUrl, apiKey, … }` block here made the generic host carry
    // one vendor's identity, and would have grown a sibling per provider.
  },
  s3: {
    region: process.env.S3_REGION || process.env.AWS_REGION || "us-east-1",
    bucket: process.env.S3_BUCKET || "",
    endpoint: process.env.S3_ENDPOINT || "",
    accessKeyId:
      process.env.AWS_ACCESS_KEY_ID || process.env.S3_ACCESS_KEY_ID || "",
    secretAccessKey:
      process.env.AWS_SECRET_ACCESS_KEY ||
      process.env.S3_SECRET_ACCESS_KEY ||
      "",
    forcePathStyle: parseBoolean(process.env.S3_FORCE_PATH_STYLE, false),
  },
  publicS3: {
    region: process.env.PUBLIC_S3_REGION || "auto",
    bucket: process.env.PUBLIC_S3_BUCKET || "",
    endpoint: process.env.PUBLIC_S3_ENDPOINT || "",
    accessKeyId: process.env.PUBLIC_S3_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.PUBLIC_S3_SECRET_ACCESS_KEY || "",
    forcePathStyle: parseBoolean(process.env.PUBLIC_S3_FORCE_PATH_STYLE, true),
    baseUrl: stripTrailingSlash(process.env.PUBLIC_S3_BASE_URL || ""),
  },
  blog: {
    notionApiKey: process.env.NOTION_BLOG_API_KEY || "",
    notionApiBaseUrl: stripTrailingSlash(
      process.env.NOTION_API_BASE_URL || "https://api.notion.com",
    ),
    notionDatabaseId: process.env.NOTION_BLOG_DATABASE_ID || "",
    notionDataSourceId: process.env.NOTION_BLOG_DATA_SOURCE_ID || "",
    notionVersion: process.env.NOTION_BLOG_VERSION || "2026-03-11",
    assetMaxBytes: parsePositiveInteger(
      process.env.BLOG_ASSET_MAX_BYTES,
      15 * 1024 * 1024,
    ),
  },
  sourceUpload: {
    mode: parseSourceUploadMode(process.env.SOURCE_UPLOAD_MODE),
  },
  documentParsing: {
    // Credentials do not enable the AnyDoc OCR branch.
    ocrEnabled: parseStrictBooleanEnv("DOCUMENT_PARSE_OCR_ENABLED", false),
    ocrProvider: parseDocumentOption(
      "DOCUMENT_PARSE_OCR_PROVIDER",
      ["pdf2markdown", "deepseek"] as const,
      "pdf2markdown",
    ),
    // Only read when DOCUMENT_PARSE_OCR_PROVIDER=deepseek. A key alone never
    // enables OCR; DEEPSEEK_ENABLED (the chat Provider switch) is not consulted.
    deepseekOcr: {
      apiKey: process.env.DEEPSEEK_API_KEY?.trim() || "",
    },
    imageStrategy: parseDocumentOption(
      "DOCUMENT_PARSE_IMAGE_STRATEGY",
      ["vision", "ocr"] as const,
      "vision",
    ),
    // Configurable so shipping a new parser version does not require a code
    // change to become the default for newly ingested sources.
    defaultParserVersion:
      process.env.DOCUMENT_PARSE_DEFAULT_PARSER_VERSION?.trim() ||
      "v5-anydoc-numeric-preserving-0.2.4",
    defaultChunkSize: parsePositiveInteger(
      process.env.DOCUMENT_PARSE_DEFAULT_CHUNK_SIZE,
      1000,
    ),
  },
  vectorSearch: {
    /**
     * Ceiling enforced by PgVectorProvider. Tied to the pgvector column/index
     * configuration in use, not an inherent limit — raising it requires
     * confirming the HNSW indexes can support the wider vectors.
     */
    maxDimensions: parsePositiveInteger(
      process.env.VECTOR_SEARCH_MAX_DIMENSIONS,
      2000,
    ),
  },
  pdf2markdown: {
    apiKey: process.env.PDF2MARKDOWN_API_KEY || "",
    baseUrl: stripTrailingSlash(
      process.env.PDF2MARKDOWN_BASE_URL || "https://pdf2markdown.io/api",
    ),
    output: parsePdf2MarkdownOutput(process.env.PDF2MARKDOWN_OUTPUT, "all"),
    pollInitialDelayMs: parsePositiveNumber(
      process.env.PDF2MARKDOWN_POLL_INITIAL_DELAY_MS,
      2000,
    ),
    pollMaxDelayMs: parsePositiveNumber(
      process.env.PDF2MARKDOWN_POLL_MAX_DELAY_MS,
      15000,
    ),
    pollMaxAttempts: parsePositiveNumber(
      process.env.PDF2MARKDOWN_POLL_MAX_ATTEMPTS,
      40,
    ),
    requestTimeoutMs: parsePositiveNumber(
      process.env.PDF2MARKDOWN_REQUEST_TIMEOUT_MS,
      30000,
    ),
  },
  // IndexNow: tell participating search engines which public pages changed.
  // Off unless INDEXNOW_ENABLED is true; then INDEXNOW_KEY is required. A
  // malformed switch or key fails configuration loading.
  indexNow: resolveIndexNowSettings(),
  market: {
    // The MCP catalog now lives in-process (sourceweft-api retired). This flag
    // just feature-gates the market; there is no external service, signing, or
    // trust-key configuration anymore.
    enabled: parseBoolean(process.env.MARKET_ENABLED, true),
    // How often to federate the catalog from upstream MCP registries.
    federationIntervalMs: parsePositiveNumber(
      process.env.MARKET_FEDERATION_INTERVAL_MS,
      6 * 60 * 60 * 1000,
    ),
    // Users allowed to review/publish/reject submitted MCP servers. A v1
    // allowlist; the gate is abstracted (requireMarketAdmin) so this can later
    // become a DB-backed role without touching the endpoints.
    adminUserIds: parseCsv(process.env.MARKET_ADMIN_USER_IDS),
    // The MCP AI overview backfill pace, read by the scheduler: one batch of
    // `overviewBatchSize` versions is queued every `overviewIntervalMs` while
    // the system model is ready (scheduler/schedules/mcp-overview.ts). The
    // defaults work a large catalog through at about 260 overviews an hour;
    // raise them for a while to get through a backlog, then put them back.
    // The jobs run behind tenant work on the worker either way. A value that
    // is not an integer or is out of range fails configuration loading.
    aiOffPeakOnly: parseStrictBooleanEnv("MARKET_AI_OFF_PEAK_ONLY", false),
    skillOverviewBatchSize: parseBoundedIntegerEnv({
      name: "SKILL_OVERVIEW_BATCH_SIZE",
      fallback: 20,
      min: 1,
      max: 1000,
    }),
    overviewBatchSize: parseBoundedIntegerEnv({
      name: "MCP_OVERVIEW_BATCH_SIZE",
      fallback: 20,
      min: 1,
      max: 1000,
    }),
    overviewIntervalMs: parseBoundedIntegerEnv({
      name: "MCP_OVERVIEW_INTERVAL_MS",
      fallback: 5 * 60 * 1000,
      min: 10_000,
      max: 24 * 60 * 60 * 1000,
    }),
  },
  // Only the explicit local development mode relaxes endpoint address policy.
  // Test, production and an omitted NODE_ENV retain the same strict checks.
  endpointAddressChecksEnabled: process.env.NODE_ENV !== "development",
  mcpAllowedInternalOrigins: parseAllowedInternalOrigins(
    "MCP_ALLOWED_INTERNAL_ORIGINS",
    process.env.MCP_ALLOWED_INTERNAL_ORIGINS,
  ),
  llmAllowedInternalOrigins: parseAllowedInternalOrigins(
    "LLM_ALLOWED_INTERNAL_ORIGINS",
    process.env.LLM_ALLOWED_INTERNAL_ORIGINS,
  ),
  // Private WebDAV servers a connector may reach with a stored credential.
  // Separate from the MCP and LLM lists so listing one never widens another.
  webdavAllowedInternalOrigins: parseAllowedInternalOrigins(
    "WEBDAV_ALLOWED_INTERNAL_ORIGINS",
    process.env.WEBDAV_ALLOWED_INTERNAL_ORIGINS,
  ),
  mcpOAuth: {
    // Callback our backend exposes for the MCP OAuth authorization-code flow. It
    // must be registered with any confidential (non-DCR) provider's OAuth app;
    // DCR/public providers pick it up automatically.
    redirectUrl:
      process.env.MCP_OAUTH_REDIRECT_URL?.trim() ||
      `${resolveApiBaseUrl()}/v1/mcp/oauth/callback`,
    // Client name advertised during (dynamic) registration / authorization.
    clientName: process.env.MCP_OAUTH_CLIENT_NAME?.trim() || "SourceWeft",
    // Confidential clients for providers without DCR, keyed by issuer origin. A
    // client is only ever used for its matching issuer; DCR/public providers
    // need no entry. See parseOAuthClients.
    clients: parseOAuthClients(process.env.MCP_OAUTH_CLIENTS),
  },
  modelPricingSyncIntervalMs: parsePositiveNumber(
    process.env.MODEL_PRICING_SYNC_INTERVAL_MS,
    60 * 60 * 1000,
  ),
  // Periodic in-process refresh of the normalized model catalog (models.dev +
  // LiteLLM + overrides) so long-running servers pick up capability/pricing
  // updates without a restart. 0 disables (rely on startup preheat only).
  modelCatalogRefreshIntervalMs: parsePositiveNumber(
    process.env.MODEL_CATALOG_REFRESH_INTERVAL_MS,
    6 * 60 * 60 * 1000,
  ),
  modelGatewayEncryptionSecret: requireEnv("MODEL_GATEWAY_ENCRYPTION_SECRET"),
  // The platform's own model calls (market overviews, MCP classification),
  // which belong to no tenant. They borrow the non-secret definition of the
  // global Provider named here and always use this dedicated key — never that
  // Provider's global key or its global activation. The switch is strict: an
  // invalid value fails configuration loading. See
  // shared/model-gateway/system-client.ts.
  systemModel: {
    enabled: parseStrictBooleanEnv("SYSTEM_MODEL_ENABLED", false),
    provider: process.env.SYSTEM_MODEL_PROVIDER?.trim() || "",
    apiKey: process.env.SYSTEM_MODEL_API_KEY?.trim() || "",
    model: process.env.SYSTEM_MODEL_NAME?.trim() || "",
    // OpenRouter hosts the system model is restricted to (`provider.only`),
    // comma-separated. Entries are kept as written, empty ones included, so
    // a malformed list is reported by readiness instead of quietly shrunk.
    providerOnly: parseProviderOnly(process.env.SYSTEM_MODEL_PROVIDER_ONLY),
  },
  openrouterModelsApiUrl:
    process.env.OPENROUTER_MODELS_API_URL ||
    "https://openrouter.ai/api/v1/models",
  openrouterAppReferer: "https://sourceweft.com",
  litellmPricingUrl:
    process.env.LITELLM_PRICING_URL ||
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  modelsDevApiUrl:
    process.env.MODELS_DEV_API_URL || "https://models.dev/api.json",
  byokDefaultProviderKind:
    process.env.BYOK_DEFAULT_PROVIDER_KIND?.trim() || "openai-compatible",
  auth: {
    secret: requireEnv("BETTER_AUTH_SECRET"),
    baseUrl: resolveApiBaseUrl(),
    webBaseUrl: resolveWebBaseUrl(),
    artifactFrameOrigins: resolveArtifactFrameOrigins(),
    errorUrl: resolveAuthErrorUrl(),
    trustedOrigins: resolveTrustedOrigins(),
    googleSignInWebClientId:
      process.env.AUTH_GOOGLE_SIGNIN_WEB_CLIENT_ID?.trim() || "",
    googleSignInWebClientSecret:
      process.env.AUTH_GOOGLE_SIGNIN_WEB_CLIENT_SECRET?.trim() || "",
    googleOneTapClientId:
      process.env.AUTH_GOOGLE_ONE_TAP_CLIENT_ID?.trim() || "",
    googleMobileClientId: process.env.AUTH_GOOGLE_MOBILE_CLIENT_ID || "",
    // The iOS app's own Google OAuth client; its ID tokens are accepted, and
    // the id is handed to the app through /v1/auth/config.
    googleIosClientId: process.env.AUTH_GOOGLE_IOS_CLIENT_ID?.trim() || "",
    // Bundle id of the iOS app whose Sign in with Apple identity tokens are
    // accepted. Empty leaves Sign in with Apple off. When it is set, the Sign
    // in with Apple key (team id, key id, private key) must be set too.
    appleAppBundleId: appleSignIn.appBundleId,
    // Apple Services ID of the web sign-in (the browser redirect flow). Empty
    // leaves web Sign in with Apple off; when set, the key must be set too.
    appleServicesId: appleSignIn.servicesId,
    appleTeamId: appleSignIn.teamId,
    appleKeyId: appleSignIn.keyId,
    applePrivateKey: appleSignIn.privateKey,
    githubClientId: process.env.AUTH_GITHUB_CLIENT_ID || "",
    githubClientSecret: process.env.AUTH_GITHUB_CLIENT_SECRET || "",
    passkey: {
      rpId:
        process.env.AUTH_PASSKEY_RP_ID || new URL(resolveWebBaseUrl()).hostname,
      rpName: process.env.AUTH_PASSKEY_RP_NAME || "SourceWeft",
      origin: resolvePasskeyOrigin(),
    },
    extensionClientId:
      process.env.AUTH_EXTENSION_CLIENT_ID || "sourceweft-extension",
    extensionId: resolveExtensionId(),
    extensionEnabled: Boolean(resolveExtensionId()),
    extensionRedirectUri: resolveExtensionRedirectUri(),
  },
  mail: {
    provider: process.env.MAIL_PROVIDER || "console",
    fromAddress: process.env.MAIL_FROM_ADDRESS || "noreply@example.com",
    fromName: process.env.MAIL_FROM_NAME || "SourceWeft",
    plunkApiBaseUrl:
      process.env.PLUNK_API_BASE_URL || "https://next-api.useplunk.com",
    plunkApiKey: process.env.PLUNK_API_KEY || "",
  },
  capability: {
    builtinNamespace:
      process.env.SOURCEWEFT_CAPABILITY_NAMESPACE?.trim() || "sourceweft",
    storagePointerPrefix:
      process.env.SOURCEWEFT_CAPABILITY_STORAGE_POINTER_PREFIX?.trim() ||
      "capability-package:",
  },
  ops: {
    alertsEnabled: parseBoolean(process.env.BACKEND_ALERTS_ENABLED, true),
    alertEmails: parseCsv(process.env.OPS_ALERT_EMAILS),
    alertCooldownMinutes: parsePositiveNumber(
      process.env.OPS_ALERT_COOLDOWN_MINUTES,
      30,
    ),
    alertMinLevel: parseAlertLevel(process.env.OPS_ALERT_MIN_LEVEL, "warn"),
  },
};
