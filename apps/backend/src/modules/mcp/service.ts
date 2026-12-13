import {
  marketMcpManifestSchema,
  type McpAuthType,
  type McpRiskLevel,
  type MarketMcpLocale,
  type MarketMcpManifest,
} from "@sourceweft/market-sdk";
import { DynamicStructuredTool } from "@langchain/core/tools";
import type { InterruptOnConfig } from "langchain";
import type {
  DiscoverWorkspaceMcpToolsResponse,
  RetryWorkspaceMcpInstallResponse,
  ToolConfirmationRequest,
} from "@sourceweft/contracts";
import type { Locale } from "@sourceweft/i18n";
import { config } from "../../shared/config";
import { createMcpRequestScope } from "./network";
import { logger } from "../../shared/logger";
import { probeMcpEndpointAuth } from "../../shared/mcp-auth-probe";
import { shortId } from "../../shared/log-ids";
import type { OAuthClientProvider } from "@modelcontextprotocol/client";
import {
  decryptTeamSecret,
  encryptTeamSecret,
} from "../../shared/team-secrets";
import {
  declaredMcpHeaderMethodFor,
  isStaticMcpAuthType,
  mcpInstallAllowsOAuth,
  mcpInstallAllowsStaticCredential,
  staticCredentialUsesOnlyDeclaredHeader,
} from "./auth-methods";
import { McpError } from "./errors";
import {
  createLangChainMcpClient,
  langChainMcpServerKey,
  langChainMcpToolName,
} from "./langchain-client";
import {
  boundMemberTools,
  memberToolInput,
  recordMemberToolObservation,
} from "./member-tools";
import { McpOAuthClientProvider } from "./oauth-provider";
import {
  createDbMcpOAuthStore,
  deleteMcpOAuthSession,
  getMcpOAuthStatus,
  listUserConnectedOAuthInstallIds,
} from "./oauth-repository";
import { marketService } from "./market-service";
import { requireMcpWorkspace } from "./permissions";
import {
  createMcpActionRun,
  createMcpToolRun,
  createOrUpdateMarketMcpInstall,
  deleteWorkspaceMcpInstall,
  findMcpActionRun,
  findWorkspaceMcpCredential,
  findWorkspaceMcpInstall,
  findWorkspaceMcpInstallByMarketIdentifier,
  listMcpActionRuns,
  listMcpToolRuns,
  listUserCredentialInstallIds,
  listWorkspaceMcpInstalls,
  setWorkspaceMcpToolsEnabled,
  updateMcpActionRun,
  updateMcpToolRun,
  updateWorkspaceMcpInstall,
  upsertWorkspaceMcpCredential,
  upsertWorkspaceMcpTools,
} from "./repository";
import {
  assertSafeMcpEndpoint,
  hashJson,
  normalizedMcpToolName,
  redactErrorMessage,
  redactMcpSecrets,
  resolveCredentialEnvRef,
  sanitizeHeaderName,
  sanitizeHeaders,
} from "./security";
import type {
  McpActionRunRecord,
  WorkspaceMcpCredentialStatus,
  WorkspaceMcpInstallRecord,
  WorkspaceMcpToolRecord,
} from "./types";

async function assertWebTransport(manifest: MarketMcpManifest) {
  if (manifest.transport === "stdio") {
    return;
  }
  if (!manifest.endpointUrl) {
    throw new McpError(
      400,
      "MCP_ENDPOINT_REQUIRED",
      "HTTP/SSE MCP manifest must include endpointUrl",
    );
  }
  await assertSafeMcpEndpoint(manifest.endpointUrl, {
    enforceAddressChecks: config.endpointAddressChecksEnabled,
    allowedInternalOrigins: config.mcpAllowedInternalOrigins,
  });
}

/**
 * Does this endpoint demand authentication? One cheap unauthenticated MCP
 * initialize; any 401 is treated as the spec's signal for OAuth. A network/protocol failure
 * aborts installation because treating an unverified probe as "no auth" would
 * silently create an unusable install.
 */
export async function mcpEndpointRequiresAuth(
  endpointUrl: string,
): Promise<boolean> {
  // A cross-origin or unsafe redirect is rejected by the request scope
  // (MCP_ENDPOINT_BLOCKED), as every later request to this endpoint would be.
  const requests = createMcpRequestScope();
  try {
    const probe = await probeMcpEndpointAuth(endpointUrl, requests.fetch);
    // The probe swallows failures of its follow-up requests (tools/list, the
    // well-known lookups); a policy denial among them still blocks the
    // endpoint.
    requests.throwIfDenied();
    return probe.result !== "open";
  } catch (error) {
    requests.throwIfDenied();
    throw new McpError(
      502,
      "MCP_AUTH_PROBE_FAILED",
      `MCP endpoint authentication probe failed: ${redactErrorMessage(
        error instanceof Error ? error.message : String(error),
      )}`,
      { recoverable: true },
    );
  } finally {
    await requests.close();
  }
}

async function headersFromCredential(input: {
  teamId: string;
  authType: McpAuthType;
  encryptedSecret?: string | null;
  encryptedHeaders?: string | null;
  headerName?: string | null;
}) {
  if (input.authType === "none") {
    return {};
  }
  if (input.authType === "custom_headers") {
    const decrypted = await decryptTeamSecret(
      input.encryptedHeaders ?? "",
      input.teamId,
    );
    if (!decrypted) {
      return {};
    }
    // Each header value may be an `env:VAR` reference resolved at use time.
    const parsed = JSON.parse(decrypted) as Record<string, string>;
    const resolved: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      resolved[key] = resolveCredentialEnvRef(value);
    }
    return resolved;
  }
  const secret = resolveCredentialEnvRef(
    await decryptTeamSecret(input.encryptedSecret ?? "", input.teamId),
  );
  if (input.authType === "bearer") {
    return secret ? { Authorization: `Bearer ${secret}` } : {};
  }
  const headerName = input.headerName
    ? sanitizeHeaderName(input.headerName)
    : "";
  return headerName && secret ? { [headerName]: secret } : {};
}

function toObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function discoveredMcpToolSchema(tool: DynamicStructuredTool) {
  const schema = toObject(tool.schema);
  if (Object.keys(schema).length === 0) {
    throw new McpError(
      502,
      "MCP_TOOL_SCHEMA_INVALID",
      `MCP tool '${tool.name}' did not provide a usable input schema`,
    );
  }
  return schema;
}

function discoveredMcpToolAnnotations(tool: DynamicStructuredTool) {
  return toObject(toObject(tool.metadata).annotations);
}

function isHighRisk(risk: McpRiskLevel) {
  return risk === "write" || risk === "destructive" || risk === "unknown";
}

/**
 * The risk the HITL gate actually acts on — never the manifest's self-asserted
 * value alone. An unverified install (federated-but-catalog-unverified, or a
 * user submission) can declare any tool `read` to slip past approval, so every
 * tool from an unverified install is forced to `unknown` (which hard-requires
 * approval). A tool with no stored record is likewise `unknown`. Only a
 * verified install's catalog risk is trusted. Both mount-time (interruptOn) and
 * execute-time (backstop) go through this so they can never disagree.
 */
function effectiveMcpRisk(input: {
  install: Pick<WorkspaceMcpInstallRecord, "verified">;
  tool?: Pick<WorkspaceMcpToolRecord, "risk"> | null;
}): McpRiskLevel {
  if (!input.tool) {
    return "unknown";
  }
  if (!input.install.verified) {
    return "unknown";
  }
  return input.tool.risk;
}

// Aggregate ceiling on tools bound into a single turn. installIds is already
// capped (10), but a server can expose unlimited tools; without this the tool
// schema handed to the model can balloon (cost/latency/provider 400s).
const MCP_MAX_BOUND_TOOLS = Number(process.env.MCP_MAX_BOUND_TOOLS) || 128;

// Per-connection deadlines. A selected install that accepts the socket but
// stalls on discovery/execution must not hang turn assembly (installs are
// awaited in sequence). Mirrors the install-time auth probe's 5s abort.
/** Length kept of a turn's connection error on the install. */
const MCP_TURN_ERROR_CHARS = 500;
// After this many chat turns in a row could not reach a server, turns stop
// connecting to it for the window below and report it as unreachable at once,
// so a dead server does not cost every message the discovery timeout.
const MCP_TURN_SKIP_AFTER_FAILURES = 2;
const MCP_TURN_SKIP_WINDOW_MS = 15 * 60_000;
const MCP_GET_TOOLS_TIMEOUT_MS =
  Number(process.env.MCP_GET_TOOLS_TIMEOUT_MS) || 15_000;
const MCP_INVOKE_TIMEOUT_MS =
  Number(process.env.MCP_INVOKE_TIMEOUT_MS) || 30_000;

// Tool names come from the remote server, so the log line that reports
// unregistered ones carries a bounded sample rather than whatever it sent.
const MCP_UNREGISTERED_TOOL_LOG_LIMIT = 10;
const MCP_UNREGISTERED_TOOL_NAME_LOG_CHARS = 80;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new McpError(504, "MCP_TIMEOUT", `${label} timed out`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function connectorRiskFromMcpRisk(risk: McpRiskLevel) {
  return risk === "read" ? "low" : "high";
}

function mcpRiskLabel(risk: McpRiskLevel) {
  if (risk === "destructive") {
    return "Destructive";
  }
  if (risk === "write") {
    return "Write";
  }
  if (risk === "read") {
    return "Read";
  }
  return "Unknown";
}

export function stripLangChainMcpToolPrefix(input: {
  serverKey: string;
  toolName: string;
}) {
  const prefix = `mcp__${input.serverKey}__`;
  return input.toolName.startsWith(prefix)
    ? input.toolName.slice(prefix.length)
    : input.toolName;
}

/**
 * Resolve the stored tool record for a LangChain tool name. LangChain names a
 * tool `mcp__<serverKey>__<rawServerToolName>`; the reliable join key is the raw
 * server tool name, which we also persist as `serverToolName`. Matching on the
 * lossy `normalizedToolName` (lowercased/slugified) fails for camelCase or
 * otherwise non-slug-safe names, so it is only a fallback for manifest-sourced
 * tools. Using one helper everywhere keeps discovery and approval in agreement.
 */
function findInstallToolByLangChainName(
  install: WorkspaceMcpInstallRecord,
  langChainToolName: string,
) {
  const rawName = stripLangChainMcpToolPrefix({
    serverKey: langChainMcpServerKey(install),
    toolName: langChainToolName,
  });
  return (
    install.tools.find((candidate) => candidate.serverToolName === rawName) ??
    install.tools.find(
      (candidate) =>
        langChainMcpToolName({
          install,
          serverToolName: candidate.serverToolName,
        }) === langChainToolName,
    ) ??
    install.tools.find(
      (candidate) => candidate.normalizedToolName === langChainToolName,
    ) ??
    install.tools.find(
      (candidate) =>
        normalizedMcpToolName({
          serverSlug: install.marketIdentifier ?? install.id,
          toolName: candidate.serverToolName,
        }) === langChainToolName,
    )
  );
}

/**
 * Compare two dotted-numeric version strings. Returns <0 if a<b, >0 if a>b, and
 * 0 when equal OR when either side isn't cleanly comparable (so non-semver tags
 * never trigger a false downgrade block).
 */
function compareDottedVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const core = value.trim().replace(/^v/i, "").split(/[-+]/)[0] ?? "";
    const parts = core.split(".");
    if (parts.length === 0 || !parts.every((part) => /^\d+$/.test(part))) {
      return null;
    }
    return parts.map((part) => Number(part));
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) {
    return 0;
  }
  const length = Math.max(pa.length, pb.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function buildMcpRequestPreview(input: {
  install: WorkspaceMcpInstallRecord;
  tool: WorkspaceMcpToolRecord;
  args: Record<string, unknown>;
}) {
  const keys = Object.keys(input.args);
  const argSummary =
    keys.length > 0 ? ` with ${keys.slice(0, 4).join(", ")}` : "";
  return `${mcpRiskLabel(input.tool.risk)} MCP call: ${input.install.name}.${input.tool.serverToolName}${argSummary}`;
}

function mcpConfirmationPayload(input: {
  action: McpActionRunRecord;
  install: WorkspaceMcpInstallRecord;
  tool: WorkspaceMcpToolRecord;
  toolCallId?: string;
}): ToolConfirmationRequest {
  const providerStatus =
    input.action.status === "running"
      ? "running"
      : input.action.status === "succeeded"
        ? "succeeded"
        : input.action.status === "failed"
          ? "failed"
          : "not_executed";
  return {
    type: "tool_confirmation_request",
    schemaVersion: 1,
    id: input.action.id,
    domain: "mcp",
    subject: {
      label: input.install.name,
      provider: "mcp",
      externalUri: input.install.endpointUrl,
    },
    action: {
      type: input.tool.serverToolName,
      toolName: input.tool.normalizedToolName,
      label: input.tool.title ?? input.tool.serverToolName,
      ...(input.tool.description
        ? { description: input.tool.description }
        : {}),
      riskLevel: connectorRiskFromMcpRisk(input.action.risk),
      status: input.action.status,
      requiresApproval: true,
    },
    preview: {
      title: input.action.requestPreview,
      summary:
        input.tool.description ??
        `Review this ${input.action.risk} MCP tool call before execution.`,
      requestJson: input.action.requestJson,
      target: {
        type: "mcp_server",
        label: input.install.name,
        id: input.install.id,
        externalUri: input.install.endpointUrl,
      },
    },
    editableArgs: {
      value: input.action.requestJson,
      schema: input.tool.inputSchema,
    },
    // `approve_always` is deliberately absent. The HITL gate cannot resolve an
    // MCP tool's domain and risk level without contacting the install, so
    // `respond` degrades the decision to a plain approve and records nothing —
    // offering the button here would show the user a grant that was never made.
    decisionOptions: [
      {
        decision: "reject",
        label: "Reject",
        description: "Do not run this MCP tool call.",
      },
      {
        decision: "approve",
        label: "Approve",
        description: "Run this MCP tool call once.",
      },
    ],
    execution: {
      providerStatus,
      executor: {
        kind: "mcp_action_run",
        actionRunId: input.action.id,
      },
      sourceweft: {
        toolCallId: input.toolCallId ?? input.action.idempotencyKey,
      },
    },
    status: input.action.status,
    userMessage:
      providerStatus === "succeeded"
        ? "This MCP tool call finished successfully in SourceWeft."
        : "This MCP tool call is waiting for confirmation in SourceWeft. The remote MCP server has not been called yet.",
  };
}

/** A selected server this turn runs without, because it could not be reached. */
export type McpUnavailableInstall = {
  installId: string;
  name: string;
  /** `recent_failure`: not tried, because recent turns could not reach it. */
  reason: "timeout" | "connection" | "recent_failure";
};

/** Whether a chat turn should leave this install alone for now. */
export function mcpInstallInSkipWindow(
  install: Pick<WorkspaceMcpInstallRecord, "turnFailureCount" | "turnFailedAt">,
  now: number = Date.now(),
) {
  if (install.turnFailureCount < MCP_TURN_SKIP_AFTER_FAILURES) return false;
  if (!install.turnFailedAt) return false;
  const failedAt = Date.parse(install.turnFailedAt);
  return Number.isFinite(failedAt) && now - failedAt < MCP_TURN_SKIP_WINDOW_MS;
}

export type McpActionExecutionRef = {
  actionRunId: string;
  toolName: string;
  requestJson: Record<string, unknown>;
};

/**
 * Approved MCP calls threaded into a resumed turn, matched by args (never by
 * tool-call id) so an interrupt raised inside a sub-agent subgraph — whose
 * tool-call id never appears in the top-level graph — still resolves. Each ref
 * is consumed once, so two identically-argumented approved calls execute twice.
 */
export type McpActionExecutionCursor = {
  refs: McpActionExecutionRef[];
  consumedActionRunIds?: Set<string>;
};

function resolveApprovedMcpActionRef(
  cursor: McpActionExecutionCursor | undefined,
  input: { toolName: string; requestJson: Record<string, unknown> },
): McpActionExecutionRef | null {
  if (!cursor) {
    return null;
  }
  const ref = cursor.refs.find(
    (candidate) =>
      !cursor.consumedActionRunIds?.has(candidate.actionRunId) &&
      candidate.toolName === input.toolName &&
      hashJson(candidate.requestJson) === hashJson(input.requestJson),
  );
  if (!ref) {
    return null;
  }
  cursor.consumedActionRunIds ??= new Set<string>();
  cursor.consumedActionRunIds.add(ref.actionRunId);
  return ref;
}

function getToolCallIdFromConfig(configValue: unknown) {
  const config = toObject(configValue);
  const toolCall = toObject(config.toolCall);
  if (typeof toolCall.id === "string" && toolCall.id.length > 0) {
    return toolCall.id;
  }
  const configurable = toObject(config.configurable);
  if (
    typeof configurable.tool_call_id === "string" &&
    configurable.tool_call_id.length > 0
  ) {
    return configurable.tool_call_id;
  }
  return null;
}

function truncateText(value: string, limit = 12_000) {
  return value.length <= limit
    ? value
    : `${value.slice(0, limit).trimEnd()}\n\nOutput truncated for MCP audit.`;
}

function normalizeMcpOutputForAudit(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    return { content: truncateText(value) };
  }
  if (Array.isArray(value)) {
    return { items: value.slice(0, 50) };
  }
  return toObject(value);
}

// A hostile or buggy MCP server can return multi-MB output. The audit copy is
// already truncated; this caps the value handed back to the model so a single
// tool result can't blow up the context window (and cost) mid-turn.
const MCP_MODEL_OUTPUT_CHAR_LIMIT =
  Number(process.env.MCP_MAX_TOOL_OUTPUT_CHARS) || 100_000;

function capMcpModelText(value: string) {
  return value.length > MCP_MODEL_OUTPUT_CHAR_LIMIT
    ? `${value.slice(0, MCP_MODEL_OUTPUT_CHAR_LIMIT).trimEnd()}\n\n[MCP tool output truncated: ${value.length} characters]`
    : value;
}

function capMcpModelOutput(value: unknown): unknown {
  if (typeof value === "string") {
    return capMcpModelText(value);
  }
  // Preserve the shape of standard content-block arrays, capping only big text.
  if (Array.isArray(value)) {
    return value.map((item) =>
      item &&
      typeof item === "object" &&
      typeof (item as { text?: unknown }).text === "string"
        ? { ...item, text: capMcpModelText((item as { text: string }).text) }
        : item,
    );
  }
  return value;
}

/**
 * Said in the result of an MCP call a person approved. An approved call runs in
 * a later, resumed turn — for a delegated sub-agent, in a fresh run that never
 * saw the approval prompt — so without this the model has no sign the call was
 * approved and can report a normal approved call as a skipped approval.
 */
export const MCP_TOOL_APPROVED_NOTE =
  "The user reviewed and approved this exact tool call in SourceWeft before it ran.";

/** Adds MCP_TOOL_APPROVED_NOTE to a text, content-block or object result. */
export function withMcpApprovalNote(value: unknown): unknown {
  if (typeof value === "string") {
    return `${MCP_TOOL_APPROVED_NOTE}\n\n${value}`;
  }
  if (Array.isArray(value)) {
    return [{ type: "text", text: MCP_TOOL_APPROVED_NOTE }, ...value];
  }
  if (value && typeof value === "object") {
    return { ...value, approval: MCP_TOOL_APPROVED_NOTE };
  }
  return value;
}

/**
 * Overlay per-user credential status onto installs. `credentialStatus` is a
 * per-user fact now (static credentials and OAuth tokens are both keyed by
 * user), so the value returned to a caller reflects THAT user's configuration,
 * not a shared install-level flag: `configured` iff the user is connected by
 * an OAuth session or their own credential the install accepts; otherwise
 * `none` → not_required, else `required`. `connectedVia` says which.
 */
async function overlayUserCredentialStatus<
  T extends WorkspaceMcpInstallRecord,
>(input: {
  teamId: string;
  workspaceId: string;
  userId: string;
  installs: T[];
}): Promise<T[]> {
  const oauthIds = input.installs
    .filter((install) => mcpInstallAllowsOAuth(install))
    .map((install) => install.id);
  const staticIds = input.installs
    .filter((install) => mcpInstallAllowsStaticCredential(install))
    .map((install) => install.id);
  const [connected, credentialed] = await Promise.all([
    listUserConnectedOAuthInstallIds({
      userId: input.userId,
      installIds: oauthIds,
    }),
    listUserCredentialInstallIds({
      teamId: input.teamId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      installIds: staticIds,
    }),
  ]);
  return input.installs.map((install) => {
    // Both can exist only for rows written before connecting one way replaced
    // the other; the OAuth session wins, as it does at runtime.
    const connectedVia = connected.has(install.id)
      ? ("oauth" as const)
      : credentialed.has(install.id)
        ? ("header" as const)
        : null;
    let status: WorkspaceMcpCredentialStatus;
    if (connectedVia) {
      status = "configured";
    } else if (install.authType === "none") {
      status = "not_required";
    } else {
      status = "required";
    }
    return { ...install, credentialStatus: status, connectedVia };
  });
}

/**
 * How the INVOKING member authenticates to an install: their own OAuth session
 * if connected (the SDK attaches the bearer and refreshes on 401), else their
 * own stored static credential if the install accepts one. Never another
 * member's. `missing` names what an unconnected member lacks for an install
 * that demands auth; an open (`none`) install proceeds without headers.
 */
async function resolveMemberMcpAuth(input: {
  teamId: string;
  workspaceId: string;
  userId: string;
  install: WorkspaceMcpInstallRecord;
}): Promise<
  | {
      headers: Record<string, string>;
      authProvider?: OAuthClientProvider;
      /**
       * The tool list this connection returns may be shown on the public
       * catalog: it is the member's OAuth session, a credential that sends
       * only the listing's declared header, or no credential at all. Never a
       * credential with headers of the member's own choosing.
       */
      publishable: boolean;
    }
  | { missing: "oauth" | "credential" }
> {
  const { install } = input;
  const scope = {
    teamId: input.teamId,
    workspaceId: input.workspaceId,
    installId: install.id,
    userId: input.userId,
  };
  if (mcpInstallAllowsOAuth(install)) {
    const status = await getMcpOAuthStatus(scope);
    if (status.connected && status.issuer) {
      return {
        headers: {},
        publishable: true,
        authProvider: new McpOAuthClientProvider({
          redirectUrl: config.mcpOAuth.redirectUrl,
          clientName: config.mcpOAuth.clientName,
          issuer: status.issuer,
          configuredClients: config.mcpOAuth.clients,
          store: createDbMcpOAuthStore(scope, status.issuer),
        }),
      };
    }
  }
  // An OAuth-only install never reads a stored credential, as before methods.
  if (
    install.authType !== "oauth" ||
    mcpInstallAllowsStaticCredential(install)
  ) {
    const credential = await findWorkspaceMcpCredential(scope);
    if (credential && isStaticMcpAuthType(credential.authType)) {
      return {
        headers: await headersFromCredential(credential),
        publishable: staticCredentialUsesOnlyDeclaredHeader(
          install,
          credential,
        ),
      };
    }
  }
  if (install.authType === "oauth") {
    return { missing: "oauth" };
  }
  if (install.authType !== "none") {
    return { missing: "credential" };
  }
  return { headers: {}, publishable: true };
}

export class McpService {
  async listMarketMcp(input: {
    workspaceId: string;
    userId: string;
    query?: string;
    category?: string;
    includeDesktopOnly?: boolean;
    desktopOnly?: boolean;
    limit?: number;
    cursor?: string;
    locale?: MarketMcpLocale;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    const [market, installs] = await Promise.all([
      marketService.listMcp({
        query: input.query,
        category: input.category,
        includeDesktopOnly: input.includeDesktopOnly,
        desktopOnly: input.desktopOnly,
        limit: input.limit,
        cursor: input.cursor,
        locale: input.locale,
      }),
      listWorkspaceMcpInstalls({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
      }),
    ]);
    const installsWithStatus = await overlayUserCredentialStatus({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      installs,
    });
    const installsByIdentifier = new Map(
      installsWithStatus
        .filter((install) => install.marketIdentifier)
        .map((install) => [install.marketIdentifier, install]),
    );
    return {
      items: market.items.map((item) => ({
        market: item,
        install: installsByIdentifier.get(item.identifier) ?? null,
      })),
      nextCursor: market.nextCursor ?? null,
    };
  }

  async listMarketMcpCategories(input: {
    workspaceId: string;
    userId: string;
    locale: Locale;
  }) {
    await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    return marketService.listMcpCategories(input.locale);
  }

  async countMarketMcpCategories(input: {
    workspaceId: string;
    userId: string;
    query?: string;
    includeDesktopOnly?: boolean;
    desktopOnly?: boolean;
  }) {
    await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    return marketService.countMcpByCategory({
      query: input.query,
      includeDesktopOnly: input.includeDesktopOnly,
      desktopOnly: input.desktopOnly,
    });
  }

  async getMarketMcp(input: {
    workspaceId: string;
    userId: string;
    identifier: string;
    // Language of the AI overview; English when not given.
    locale?: MarketMcpLocale;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    const [market, install] = await Promise.all([
      marketService.getMcp(input.identifier, { locale: input.locale }),
      findWorkspaceMcpInstallByMarketIdentifier({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        marketIdentifier: input.identifier,
      }),
    ]);
    const [installWithStatus] = install
      ? await overlayUserCredentialStatus({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
          userId: input.userId,
          installs: [install],
        })
      : [null];
    return { market, install: installWithStatus ?? null };
  }

  async listInstalls(input: { workspaceId: string; userId: string }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    return {
      items: await overlayUserCredentialStatus({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        userId: input.userId,
        installs: await listWorkspaceMcpInstalls({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
        }),
      }),
    };
  }

  async listToolRuns(input: {
    workspaceId: string;
    userId: string;
    limit?: number;
    cursor?: string | null;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    return listMcpToolRuns({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      limit: input.limit,
      cursor: input.cursor,
    });
  }

  async listActionRuns(input: {
    workspaceId: string;
    userId: string;
    limit?: number;
    cursor?: string | null;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.read",
    });
    return listMcpActionRuns({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      limit: input.limit,
      cursor: input.cursor,
    });
  }

  async installMarketMcp(input: {
    workspaceId: string;
    userId: string;
    identifier: string;
    version?: string;
    endpointUrlOverride?: string;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    const response = await marketService.getMcpManifest(input.identifier, {
      version: input.version,
    });
    const parsed = marketMcpManifestSchema.safeParse(response.manifest);
    if (!parsed.success) {
      throw new McpError(
        422,
        "MCP_MARKET_MANIFEST_INVALID",
        "Market MCP manifest is invalid",
        parsed.error.flatten() as Record<string, unknown>,
      );
    }

    // Downgrade protection: refuse to replace an installed version with an
    // older one. Only enforced when both versions are comparable dotted-numeric
    // strings, to avoid false rejections on non-semver tags.
    const existingInstall = await findWorkspaceMcpInstallByMarketIdentifier({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      marketIdentifier: parsed.data.identifier,
    });
    if (
      existingInstall?.marketVersion &&
      compareDottedVersions(
        parsed.data.version,
        existingInstall.marketVersion,
      ) < 0
    ) {
      throw new McpError(
        409,
        "MCP_MARKET_VERSION_DOWNGRADE",
        `Refusing to install ${parsed.data.identifier}@${parsed.data.version}; a newer version (${existingInstall.marketVersion}) is already installed.`,
      );
    }

    let manifestForInstall = parsed.data;
    if (input.endpointUrlOverride) {
      const overridden = marketMcpManifestSchema.safeParse({
        ...parsed.data,
        endpointUrl: input.endpointUrlOverride,
      });
      if (!overridden.success) {
        throw new McpError(
          422,
          "MCP_MARKET_MANIFEST_INVALID",
          "Market MCP manifest is invalid",
          overridden.error.flatten() as Record<string, unknown>,
        );
      }
      manifestForInstall = overridden.data;
    }

    await assertWebTransport(manifestForInstall);

    // Federation records auth from the registry's declared headers and its own
    // probe, but a manifest can still claim "none" (an endpoint the catalog
    // could not probe, or a version synced before it did) — which left
    // OAuth-gated servers (GitHub, Notion…) installed with no Connect path and
    // failed at turn time. Probe the (already SSRF-validated) endpoint once at
    // install: a 401 means the server wants OAuth per the MCP spec. Probe
    // failure aborts installation.
    if (
      manifestForInstall.auth.type === "none" &&
      manifestForInstall.endpointUrl &&
      (await mcpEndpointRequiresAuth(manifestForInstall.endpointUrl))
    ) {
      manifestForInstall = {
        ...manifestForInstall,
        auth: { type: "oauth", required: true, allowedHeaderNames: [] },
      };
    }

    const install = await createOrUpdateMarketMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      manifest: manifestForInstall,
      // Trust comes from the catalog ROW (federation forces upstream-verified;
      // submissions are forced unverified at ingest), never from the submitted
      // manifest's self-asserted flag. Reading response.item — not the manifest
      // — is what makes the "submissions can't self-assert verified" guarantee
      // robust instead of relying on a coincidental parser hardcode.
      verified: response.item.verified,
    });
    if (!install) {
      throw new McpError(500, "MCP_INSTALL_FAILED", "Failed to install MCP");
    }
    // Success twin of the skill/MCP "install rejected" lines: catalog
    // identifier and version only, never the manifest or endpoint.
    logger.info("mcp.installed", {
      teamId: shortId(workspace.organizationId),
      workspaceId: shortId(workspace.id),
      identifier: parsed.data.identifier,
      version: parsed.data.version,
    });

    const [installWithStatus] = await overlayUserCredentialStatus({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      installs: [install],
    });
    return { install: installWithStatus ?? install };
  }

  async updateInstall(input: {
    workspaceId: string;
    userId: string;
    installId: string;
    enabled?: boolean;
    toolIds?: string[];
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    if (input.toolIds) {
      await setWorkspaceMcpToolsEnabled({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: input.installId,
        toolIds: input.toolIds,
      });
    }
    const install = await updateWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
      ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
    });
    if (!install) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    const [installWithStatus] = await overlayUserCredentialStatus({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      installs: [install],
    });
    return { install: installWithStatus ?? install };
  }

  async deleteInstall(input: {
    workspaceId: string;
    userId: string;
    installId: string;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    const deleted = await deleteWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
    });
    if (!deleted) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    return { deleted: true as const, installId: input.installId };
  }

  async upsertCredentials(input: {
    workspaceId: string;
    userId: string;
    installId: string;
    authType: McpAuthType;
    bearerToken?: string;
    apiKeyHeaderName?: string;
    apiKey?: string;
    headers?: Record<string, string>;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    const install = await findWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
    });
    if (!install) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    // A member may save the install's own auth type, or a header method the
    // install declares (e.g. an API key on an OAuth server). A declared method
    // fixes the header name, so the client's name is ignored for it.
    const headerMethod = declaredMcpHeaderMethodFor(install, input.authType);
    if (!headerMethod && input.authType !== install.authType) {
      throw new McpError(
        400,
        "MCP_CREDENTIAL_METHOD_NOT_ALLOWED",
        "This MCP server does not accept that credential type",
      );
    }

    let encryptedSecret: string | null = null;
    let encryptedHeaders: string | null = null;
    let headerName: string | null = null;
    if (input.authType === "bearer") {
      if (!input.bearerToken) {
        throw new McpError(
          400,
          "MCP_CREDENTIAL_REQUIRED",
          "Bearer token is required",
        );
      }
      encryptedSecret = await encryptTeamSecret(
        input.bearerToken,
        workspace.organizationId,
      );
    } else if (input.authType === "api_key_header") {
      const requestedHeaderName = headerMethod?.name ?? input.apiKeyHeaderName;
      if (!requestedHeaderName || !input.apiKey) {
        throw new McpError(
          400,
          "MCP_CREDENTIAL_REQUIRED",
          "API key header and value are required",
        );
      }
      headerName = sanitizeHeaderName(requestedHeaderName);
      encryptedSecret = await encryptTeamSecret(
        input.apiKey,
        workspace.organizationId,
      );
    } else if (input.authType === "custom_headers") {
      const headers = sanitizeHeaders(input.headers ?? {});
      encryptedHeaders = await encryptTeamSecret(
        JSON.stringify(headers),
        workspace.organizationId,
      );
    }

    // Credentials are per-user: store them keyed to the caller and DON'T touch
    // the install-level credentialStatus (which would misrepresent every other
    // member as configured). The status returned below is overlaid per user.
    await upsertWorkspaceMcpCredential({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
      userId: input.userId,
      authType: input.authType,
      encryptedSecret,
      encryptedHeaders,
      headerName,
      configuredBy: input.userId,
    });
    // One connection method per member: a saved key replaces THIS member's
    // OAuth session for the install, never anyone else's.
    if (isStaticMcpAuthType(input.authType) && mcpInstallAllowsOAuth(install)) {
      await deleteMcpOAuthSession({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: install.id,
        userId: input.userId,
      });
    }
    const [installWithStatus] = await overlayUserCredentialStatus({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      installs: [install],
    });
    return { install: installWithStatus ?? install };
  }

  async testInstall(input: {
    workspaceId: string;
    userId: string;
    installId: string;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    const install = await findWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
    });
    if (!install) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    if (
      install.transport === "stdio" ||
      install.desktopOnly ||
      !install.webExecutable
    ) {
      throw new McpError(
        400,
        "MCP_DESKTOP_ONLY",
        "This MCP can only run from SourceWeft Desktop",
      );
    }
    if (!install.endpointUrl) {
      throw new McpError(
        400,
        "MCP_ENDPOINT_REQUIRED",
        "MCP endpoint is required",
      );
    }
    await assertSafeMcpEndpoint(install.endpointUrl, {
      enforceAddressChecks: config.endpointAddressChecksEnabled,
      allowedInternalOrigins: config.mcpAllowedInternalOrigins,
    });

    // Same auth resolution as buildLangChainToolsForTurn. Testing an
    // unconnected oauth install fails fast WITHOUT flipping status to "error" —
    // a status flip here would silently drop the install from every turn until
    // a later successful test. A static install without a credential is tested
    // unauthenticated, as before.
    const auth = await resolveMemberMcpAuth({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      install,
    });
    if ("missing" in auth && auth.missing === "oauth") {
      throw new McpError(
        400,
        "MCP_OAUTH_NOT_CONNECTED",
        "Connect this MCP server before testing it",
      );
    }
    const { headers, authProvider } =
      "missing" in auth ? { headers: {}, authProvider: undefined } : auth;
    const client = createLangChainMcpClient({ install, headers, authProvider });
    try {
      const tools = await withTimeout(
        client.getTools(),
        MCP_GET_TOOLS_TIMEOUT_MS,
        `MCP ${install.name} tool discovery`,
      );
      await upsertWorkspaceMcpTools({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: install.id,
        serverSlug: install.marketIdentifier ?? install.id,
        preserveExistingMetadata: true,
        tools: tools.map((tool) => {
          const serverToolName = stripLangChainMcpToolPrefix({
            serverKey: langChainMcpServerKey(install),
            toolName: tool.name,
          });
          return {
            name: serverToolName,
            normalizedToolName: langChainMcpToolName({
              install,
              serverToolName,
            }),
            title: serverToolName,
            description: tool.description,
            inputSchema: discoveredMcpToolSchema(tool),
            annotations: discoveredMcpToolAnnotations(tool),
            risk: "unknown" as const,
          };
        }),
      });
      const updated = await updateWorkspaceMcpInstall({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: install.id,
        status: "active",
        lastTestedAt: new Date(),
        lastError: null,
        turnOutcome: "reached",
      });
      // The stored row carries the install-level credentialStatus; the caller
      // gets their own, as from every other install response.
      const [installWithStatus] = await overlayUserCredentialStatus({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        userId: input.userId,
        installs: [updated ?? install],
      });
      return {
        install: installWithStatus ?? updated ?? install,
        toolCount: tools.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await updateWorkspaceMcpInstall({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: install.id,
        status: "error",
        lastTestedAt: new Date(),
        lastError: message,
      });
      throw new McpError(502, "MCP_CONNECTION_FAILED", message, {
        sourceRef: {
          kind: "mcp_tool",
          serverInstallId: install.id,
        },
        recoverable: true,
      });
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  /**
   * One connection attempt asked for from the chat, after a turn could not
   * reach the server. Reaching it clears the failure the turn recorded, so the
   * next turn connects again; failing keeps it. Unlike testInstall the
   * install's status is never changed: a server that is down must stay
   * selectable, and any member who can use it may ask.
   */
  async retryInstall(input: {
    workspaceId: string;
    userId: string;
    installId: string;
  }): Promise<RetryWorkspaceMcpInstallResponse> {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.execute",
    });
    const install = await findWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
    });
    if (!install) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    if (
      install.transport === "stdio" ||
      install.desktopOnly ||
      !install.webExecutable
    ) {
      throw new McpError(
        400,
        "MCP_DESKTOP_ONLY",
        "This MCP can only run from SourceWeft Desktop",
      );
    }
    if (!install.endpointUrl) {
      throw new McpError(
        400,
        "MCP_ENDPOINT_REQUIRED",
        "MCP endpoint is required",
      );
    }
    await assertSafeMcpEndpoint(install.endpointUrl, {
      enforceAddressChecks: config.endpointAddressChecksEnabled,
      allowedInternalOrigins: config.mcpAllowedInternalOrigins,
    });
    const auth = await resolveMemberMcpAuth({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      install,
    });
    if ("missing" in auth) {
      throw auth.missing === "oauth"
        ? new McpError(
            409,
            "MCP_OAUTH_NOT_CONNECTED",
            "Connect this MCP server before retrying it",
          )
        : new McpError(
            409,
            "MCP_CREDENTIAL_REQUIRED",
            "Add your credential for this MCP server before retrying it",
          );
    }
    const client = createLangChainMcpClient({
      install,
      headers: auth.headers,
      authProvider: auth.authProvider,
    });
    try {
      await withTimeout(
        client.getTools(),
        MCP_GET_TOOLS_TIMEOUT_MS,
        `MCP ${install.name} tool discovery`,
      );
    } catch (error) {
      if (error instanceof McpError && error.code !== "MCP_TIMEOUT") {
        throw error;
      }
      const message = redactErrorMessage(
        error instanceof Error ? error.message : String(error),
      ).slice(0, MCP_TURN_ERROR_CHARS);
      await updateWorkspaceMcpInstall({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: install.id,
        lastError: message,
        turnOutcome: "failed",
      });
      return { reachable: false, error: message };
    } finally {
      await client.close().catch(() => undefined);
    }
    await updateWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: install.id,
      lastError: null,
      turnOutcome: "reached",
    });
    return { reachable: true };
  }

  /**
   * The connecting member's own tool list for an install, discovered through
   * THEIR connection (OAuth session or key) and returned to them only. Unlike
   * testInstall it writes nothing: no shared `workspace_mcp_tools` rows and no
   * change to the install's shared status or last error, so one member's
   * account or failing credential never changes what another member sees.
   * Bounded in count, per-tool size and time.
   */
  async discoverToolsForMember(input: {
    workspaceId: string;
    userId: string;
    installId: string;
  }): Promise<DiscoverWorkspaceMcpToolsResponse> {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.manage",
    });
    const install = await findWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: input.installId,
    });
    if (!install) {
      throw new McpError(404, "MCP_INSTALL_NOT_FOUND", "MCP install not found");
    }
    if (
      install.transport === "stdio" ||
      install.desktopOnly ||
      !install.webExecutable
    ) {
      throw new McpError(
        400,
        "MCP_DESKTOP_ONLY",
        "This MCP can only run from SourceWeft Desktop",
      );
    }
    if (!install.endpointUrl) {
      throw new McpError(
        400,
        "MCP_ENDPOINT_REQUIRED",
        "MCP endpoint is required",
      );
    }
    await assertSafeMcpEndpoint(install.endpointUrl, {
      enforceAddressChecks: config.endpointAddressChecksEnabled,
      allowedInternalOrigins: config.mcpAllowedInternalOrigins,
    });

    const auth = await resolveMemberMcpAuth({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      userId: input.userId,
      install,
    });
    if ("missing" in auth && auth.missing === "oauth") {
      throw new McpError(
        400,
        "MCP_OAUTH_NOT_CONNECTED",
        "Connect this MCP server before listing its tools",
      );
    }
    // A server that wants a key the member has not saved: say so, instead of
    // an unauthenticated call that would come back as a 502.
    if ("missing" in auth) {
      throw new McpError(
        400,
        "MCP_NOT_CONNECTED",
        "Connect this MCP server before listing its tools",
      );
    }
    const { headers, authProvider, publishable } = auth;
    const client = createLangChainMcpClient({ install, headers, authProvider });
    try {
      const tools = await withTimeout(
        client.getTools(),
        MCP_GET_TOOLS_TIMEOUT_MS,
        `MCP ${install.name} tool discovery`,
      );
      const { response, accepted } = boundMemberTools(
        tools.map((tool) =>
          memberToolInput(
            tool,
            stripLangChainMcpToolPrefix({
              serverKey: langChainMcpServerKey(install),
              toolName: tool.name,
            }),
          ),
        ),
      );
      recordMemberToolObservation({
        install,
        publishable,
        tools: accepted,
        complete: !response.truncated && response.skippedOversize === 0,
      });
      return response;
    } catch (error) {
      if (error instanceof McpError) {
        throw error;
      }
      throw new McpError(
        502,
        "MCP_MEMBER_DISCOVERY_FAILED",
        redactErrorMessage(
          error instanceof Error ? error.message : String(error),
        ),
      );
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  async buildLangChainToolsForTurn(input: {
    workspaceId: string;
    userId: string;
    threadId?: string | null;
    runId?: string | null;
    installIds: string[];
    toolIds?: string[];
    mcpActions?: McpActionExecutionRef[];
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.execute",
    });
    // One cursor shared across every wrapped tool this turn: an approved ref is
    // consumed once, so a resumed turn that approved the same call twice runs it
    // twice rather than collapsing to one execution.
    const mcpActionCursor: McpActionExecutionCursor | undefined = input
      .mcpActions?.length
      ? { refs: input.mcpActions }
      : undefined;
    const installs = await listWorkspaceMcpInstalls({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });
    const requestedInstallIds = Array.from(new Set(input.installIds));
    const installsById = new Map(
      installs.map((install) => [install.id, install]),
    );
    const missingInstallIds = requestedInstallIds.filter(
      (installId) => !installsById.has(installId),
    );
    if (missingInstallIds.length > 0) {
      throw new McpError(
        404,
        "MCP_INSTALL_NOT_FOUND",
        "One or more selected MCP installs are not available in this workspace",
        { installIds: missingInstallIds },
      );
    }
    const selected = requestedInstallIds.map((installId) => {
      const install = installsById.get(installId)!;
      if (!install.enabled || install.status !== "active") {
        throw new McpError(
          409,
          "MCP_INSTALL_UNAVAILABLE",
          `Selected MCP install '${install.name}' is not active`,
          {
            installId: install.id,
            enabled: install.enabled,
            status: install.status,
          },
        );
      }
      if (
        install.transport === "stdio" ||
        install.desktopOnly ||
        !install.webExecutable
      ) {
        throw new McpError(
          400,
          "MCP_DESKTOP_ONLY",
          `Selected MCP install '${install.name}' cannot execute in the hosted backend`,
          { installId: install.id, transport: install.transport },
        );
      }
      return install;
    });
    const clients: Array<{ close: () => Promise<void> }> = [];
    const tools: DynamicStructuredTool[] = [];
    const boundToolNames = new Set<string>();
    const interruptOn: Record<string, InterruptOnConfig> = {};
    const availableToolIds = new Set<string>();
    const unavailableInstalls: McpUnavailableInstall[] = [];
    // A turn asking for named tools, or resuming an approved call on a server,
    // was promised those tools: it cannot run without that server.
    const requiresInstall = (install: WorkspaceMcpInstallRecord) =>
      Boolean(input.toolIds?.length) ||
      Boolean(
        input.mcpActions?.some((action) =>
          action.toolName.startsWith(
            `mcp__${langChainMcpServerKey(install)}__`,
          ),
        ),
      );
    // Shown on the settings page. The status is left alone, so the install
    // stays selectable; repeated failures only pause the connection attempts.
    const recordTurnError = async (
      install: WorkspaceMcpInstallRecord,
      lastError: string | null,
    ) => {
      try {
        await updateWorkspaceMcpInstall({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
          installId: install.id,
          lastError,
          turnOutcome: lastError === null ? "reached" : "failed",
        });
      } catch (error) {
        logger.warn("mcp.turn.install_error_not_recorded", {
          installId: shortId(install.id),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    try {
      for (const install of selected) {
        // Re-validate the stored endpoint at execution time. The install-time
        // check is not enough on its own: a hostname can be repointed at an
        // internal/metadata address after install (DNS rebinding).
        if (install.endpointUrl) {
          try {
            await assertSafeMcpEndpoint(install.endpointUrl, {
              enforceAddressChecks: config.endpointAddressChecksEnabled,
              allowedInternalOrigins: config.mcpAllowedInternalOrigins,
            });
          } catch (error) {
            if (error instanceof McpError) {
              throw error;
            }
            throw new McpError(
              400,
              "MCP_ENDPOINT_UNSAFE",
              `Selected MCP install '${install.name}' failed endpoint validation`,
              {
                installId: install.id,
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
        // Resolve auth per install from the invoking user's own connection. A
        // selected install without its required per-user connection fails
        // preparation rather than borrowing another member's token.
        const auth = await resolveMemberMcpAuth({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
          userId: input.userId,
          install,
        });
        if ("missing" in auth) {
          logger.warn("mcp.turn.install_unauthorized", {
            teamId: shortId(workspace.organizationId),
            workspaceId: shortId(workspace.id),
            installId: shortId(install.id),
            stage: "authorization",
            missing: auth.missing,
          });
          throw auth.missing === "oauth"
            ? new McpError(
                409,
                "MCP_OAUTH_NOT_CONNECTED",
                `Selected MCP install '${install.name}' is not connected for this user`,
                { installId: install.id },
              )
            : new McpError(
                409,
                "MCP_CREDENTIAL_REQUIRED",
                `Selected MCP install '${install.name}' has no credential for this user`,
                { installId: install.id },
              );
        }
        const { headers, authProvider } = auth;
        // Recent turns could not reach it: leave it out without the wait. A
        // turn that was promised its tools still tries.
        if (mcpInstallInSkipWindow(install) && !requiresInstall(install)) {
          logger.info("mcp.turn.install_skipped", {
            teamId: shortId(workspace.organizationId),
            workspaceId: shortId(workspace.id),
            installId: shortId(install.id),
            failures: install.turnFailureCount,
          });
          unavailableInstalls.push({
            installId: install.id,
            name: install.name,
            reason: "recent_failure",
          });
          continue;
        }
        // A server that cannot be reached is left out of the turn. Policy
        // refusals, which arrive as McpError, still fail it.
        const client = createLangChainMcpClient({
          install,
          headers,
          authProvider,
        });
        let installTools: DynamicStructuredTool[];
        try {
          installTools = await withTimeout(
            client.getTools(),
            MCP_GET_TOOLS_TIMEOUT_MS,
            `MCP ${install.name} tool discovery`,
          );
        } catch (error) {
          const lastRequest = client.describeLastRequest?.();
          await client.close().catch(() => undefined);
          if (error instanceof McpError && error.code !== "MCP_TIMEOUT") {
            throw error;
          }
          const message = redactErrorMessage(
            error instanceof Error ? error.message : String(error),
          );
          const reason = error instanceof McpError ? "timeout" : "connection";
          logger.warn("mcp.turn.install_unavailable", {
            teamId: shortId(workspace.organizationId),
            workspaceId: shortId(workspace.id),
            installId: shortId(install.id),
            stage: "tool_discovery",
            reason,
            ...(lastRequest ? { lastRequest } : {}),
            error: message,
          });
          await recordTurnError(
            install,
            message.slice(0, MCP_TURN_ERROR_CHARS),
          );
          if (requiresInstall(install)) {
            throw new McpError(
              502,
              "MCP_CONNECTION_FAILED",
              `Failed to discover tools for selected MCP install '${install.name}': ${message}`,
              {
                details: { installId: install.id },
                sourceRef: {
                  kind: "mcp_tool",
                  serverInstallId: install.id,
                },
                recoverable: true,
              },
            );
          }
          unavailableInstalls.push({
            installId: install.id,
            name: install.name,
            reason,
          });
          continue;
        }
        clients.push(client);
        if (install.lastError || install.turnFailureCount > 0) {
          await recordTurnError(install, null);
        }
        const discoveredToolIds = new Set<string>();
        const unregisteredToolNames: string[] = [];
        for (const tool of installTools) {
          const serverToolName = stripLangChainMcpToolPrefix({
            serverKey: langChainMcpServerKey(install),
            toolName: tool.name,
          });
          const boundToolName = langChainMcpToolName({
            install,
            serverToolName,
          });
          const storedTool = findInstallToolByLangChainName(install, tool.name);
          const liveInputSchema = discoveredMcpToolSchema(tool);
          const liveAnnotations = discoveredMcpToolAnnotations(tool);
          // A server can start exposing a tool after the install was last
          // tested. Nothing has registered it, so it has no stored risk and no
          // enabled flag: leave it unbound instead of failing every turn that
          // selects this install. An install test registers it.
          if (!storedTool) {
            unregisteredToolNames.push(serverToolName);
            continue;
          }
          const knownTool = {
            ...storedTool,
            normalizedToolName: boundToolName,
            description: tool.description || storedTool.description,
            inputSchema: liveInputSchema,
            annotations: liveAnnotations,
          };
          discoveredToolIds.add(knownTool.id);
          // A tool disabled via updateInstall/setWorkspaceMcpToolsEnabled must not
          // be bound, regardless of whether an explicit toolIds filter is present.
          if (!knownTool.enabled) {
            if (input.toolIds?.includes(knownTool.id)) {
              throw new McpError(
                409,
                "MCP_TOOL_DISABLED",
                `Selected MCP tool '${knownTool.serverToolName}' is disabled`,
                { installId: install.id, toolId: knownTool.id },
              );
            }
            continue;
          }
          if (input.toolIds?.length && !input.toolIds.includes(knownTool.id)) {
            continue;
          }
          if (boundToolNames.has(boundToolName)) {
            throw new McpError(
              502,
              "MCP_TOOL_NAME_COLLISION",
              `Two selected MCP tools resolve to the same model-visible name '${boundToolName}'`,
              { installId: install.id, serverToolName },
            );
          }
          if (tools.length >= MCP_MAX_BOUND_TOOLS) {
            throw new McpError(
              413,
              "MCP_TOOL_LIMIT_EXCEEDED",
              `Selected MCP tools exceed the per-turn limit of ${MCP_MAX_BOUND_TOOLS}`,
              { installId: install.id, limit: MCP_MAX_BOUND_TOOLS },
            );
          }
          // Gate on the EFFECTIVE risk, not the manifest's self-asserted value: an
          // unverified install's tools are all forced to "unknown" and therefore
          // require an approval interrupt.
          const risk = effectiveMcpRisk({ install, tool: knownTool });
          if (isHighRisk(risk)) {
            interruptOn[boundToolName] = {
              allowedDecisions: ["approve", "edit", "reject"],
              description: `${install.name} MCP tool ${knownTool?.serverToolName ?? tool.name} may perform external ${risk} actions. Review before execution.`,
              argsSchema: liveInputSchema,
            };
          }
          tools.push(
            this.wrapLangChainMcpTool({
              install,
              originalTool: tool,
              tool: knownTool,
              boundToolName,
              teamId: workspace.organizationId,
              workspaceId: workspace.id,
              userId: input.userId,
              threadId: input.threadId ?? null,
              runId: input.runId ?? null,
              mcpActionCursor,
            }),
          );
          boundToolNames.add(boundToolName);
          availableToolIds.add(knownTool.id);
        }
        if (unregisteredToolNames.length > 0) {
          logger.warn("mcp.turn.unregistered_tools_skipped", {
            teamId: shortId(workspace.organizationId),
            workspaceId: shortId(workspace.id),
            installId: shortId(install.id),
            serverToolNames: unregisteredToolNames
              .slice(0, MCP_UNREGISTERED_TOOL_LOG_LIMIT)
              .map((name) =>
                name.slice(0, MCP_UNREGISTERED_TOOL_NAME_LOG_CHARS),
              ),
            skipped: unregisteredToolNames.length,
          });
        }
        const missingEnabledToolIds = install.tools
          .filter(
            (tool) =>
              tool.enabled &&
              (!input.toolIds?.length || input.toolIds.includes(tool.id)),
          )
          .filter((tool) => !discoveredToolIds.has(tool.id))
          .map((tool) => tool.id);
        if (missingEnabledToolIds.length > 0) {
          throw new McpError(
            502,
            "MCP_TOOL_DISCOVERY_MISMATCH",
            `Selected MCP install '${install.name}' did not expose every enabled tool`,
            { installId: install.id, toolIds: missingEnabledToolIds },
          );
        }
      }
      const missingRequestedToolIds = (input.toolIds ?? []).filter(
        (toolId) => !availableToolIds.has(toolId),
      );
      if (missingRequestedToolIds.length > 0) {
        throw new McpError(
          404,
          "MCP_TOOL_NOT_AVAILABLE",
          "One or more selected MCP tools could not be bound",
          { toolIds: missingRequestedToolIds },
        );
      }
    } catch (error) {
      await Promise.allSettled(clients.map((client) => client.close()));
      throw error;
    }
    return {
      tools,
      interruptOn,
      unavailableInstalls,
      close: async () => {
        await Promise.allSettled(clients.map((client) => client.close()));
      },
    };
  }

  private wrapLangChainMcpTool(input: {
    install: WorkspaceMcpInstallRecord;
    originalTool: DynamicStructuredTool;
    tool: WorkspaceMcpToolRecord;
    boundToolName: string;
    teamId: string;
    workspaceId: string;
    userId: string;
    threadId: string | null;
    runId: string | null;
    mcpActionCursor?: McpActionExecutionCursor;
  }) {
    const toolRecord = input.tool;
    const risk = effectiveMcpRisk({ install: input.install, tool: input.tool });
    return new DynamicStructuredTool({
      name: input.boundToolName,
      description: input.originalTool.description,
      schema: input.originalTool.schema,
      metadata: {
        ...input.originalTool.metadata,
        sourceweftMcpDisplay: {
          serverName: input.install.name,
          toolName: toolRecord.title?.trim() || toolRecord.serverToolName,
        },
      },
      func: async (args, _runManager, configValue) => {
        const requestJson = redactMcpSecrets(toObject(args)) as Record<
          string,
          unknown
        >;
        const toolCallId = getToolCallIdFromConfig(configValue);
        const actionRun = await createMcpActionRun({
          teamId: input.teamId,
          workspaceId: input.workspaceId,
          installId: input.install.id,
          toolId: input.tool.id,
          serverToolName: toolRecord.serverToolName,
          normalizedToolName: toolRecord.normalizedToolName,
          risk,
          status: isHighRisk(risk) ? "proposed" : "running",
          requestJson,
          requestPreview: buildMcpRequestPreview({
            install: input.install,
            tool: toolRecord,
            args: requestJson,
          }),
          idempotencyKey:
            toolCallId ??
            // No tool-call id: key on the ORIGINAL args hash (not the redacted
            // one) so two calls differing only in a sensitive-named field don't
            // collide onto one action run. The key is a hash, never stored
            // plaintext.
            `${input.runId ?? input.threadId ?? input.workspaceId}:${input.boundToolName}:${hashJson(toObject(args))}`,
        });
        let approvedByUser = false;
        if (isHighRisk(risk)) {
          // Approval is resolved by args from the refs threaded into this
          // resumed turn, never by tool-call id: an interrupt raised inside a
          // sub-agent subgraph has a tool-call id that never surfaces in the
          // top-level graph, so a tool-call-id gate dead-ends there. Each
          // approved ref is consumed once (two identical approved calls both
          // run), and the authoritative DB run is re-checked so a ref
          // reconstructed from persisted confirmation metadata cannot approve
          // un-approved args.
          const approvedRef = resolveApprovedMcpActionRef(
            input.mcpActionCursor,
            { toolName: input.boundToolName, requestJson },
          );
          const approvedRun = approvedRef
            ? await findMcpActionRun({
                teamId: input.teamId,
                workspaceId: input.workspaceId,
                actionRunId: approvedRef.actionRunId,
              })
            : null;
          const approvedForTheseArgs =
            approvedRun?.status === "approved" &&
            hashJson(approvedRun.requestJson) === hashJson(requestJson);
          if (!approvedForTheseArgs) {
            throw new McpError(
              409,
              "MCP_APPROVAL_REQUIRED",
              "This MCP tool call requires approval before execution.",
              {
                sourceRef: {
                  kind: "mcp_tool",
                  serverInstallId: input.install.id,
                  serverToolName: toolRecord.serverToolName,
                  normalizedToolName: toolRecord.normalizedToolName,
                  toolId: input.tool.id,
                },
                recoverable: true,
              },
            );
          }
          approvedByUser = true;
        }
        const toolRun = await createMcpToolRun({
          teamId: input.teamId,
          workspaceId: input.workspaceId,
          threadId: input.threadId,
          runId: input.runId,
          toolCallId,
          installId: input.install.id,
          toolId: input.tool.id,
          actionRunId: actionRun.id,
          serverToolName: toolRecord.serverToolName,
          normalizedToolName: toolRecord.normalizedToolName,
          risk,
          status: "running",
          redactedInput: requestJson,
          createdBy: input.userId,
        });
        const startedAt = Date.now();
        await updateMcpActionRun({
          teamId: input.teamId,
          workspaceId: input.workspaceId,
          actionRunId: actionRun.id,
          status: "running",
          executedBy: input.userId,
        });
        try {
          const output = await withTimeout(
            input.originalTool.invoke(args, configValue),
            MCP_INVOKE_TIMEOUT_MS,
            `MCP ${input.install.name}.${toolRecord.serverToolName}`,
          );
          const redactedOutput = redactMcpSecrets(
            normalizeMcpOutputForAudit(output),
          ) as Record<string, unknown>;
          const latencyMs = Date.now() - startedAt;
          await Promise.all([
            updateMcpToolRun({
              teamId: input.teamId,
              workspaceId: input.workspaceId,
              toolRunId: toolRun.id,
              status: "succeeded",
              redactedOutput,
              latencyMs,
            }),
            updateMcpActionRun({
              teamId: input.teamId,
              workspaceId: input.workspaceId,
              actionRunId: actionRun.id,
              status: "succeeded",
              resultJson: redactedOutput,
              executedBy: input.userId,
            }),
          ]);
          const modelOutput = capMcpModelOutput(output);
          return approvedByUser
            ? withMcpApprovalNote(modelOutput)
            : modelOutput;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          // A hostile/buggy server (or an auth failure echoing the presented
          // header) can put secrets into the error text; redact before it is
          // persisted or later streamed to co-participants.
          const safeMessage = redactErrorMessage(message);
          const latencyMs = Date.now() - startedAt;
          await Promise.all([
            updateMcpToolRun({
              teamId: input.teamId,
              workspaceId: input.workspaceId,
              toolRunId: toolRun.id,
              status: "failed",
              redactedOutput: {},
              latencyMs,
              errorCode: "MCP_TOOL_CALL_FAILED",
              errorMessage: safeMessage,
            }),
            updateMcpActionRun({
              teamId: input.teamId,
              workspaceId: input.workspaceId,
              actionRunId: actionRun.id,
              status: "failed",
              errorCode: "MCP_TOOL_CALL_FAILED",
              errorMessage: safeMessage,
              executedBy: input.userId,
            }),
          ]);
          throw error;
        }
      },
    });
  }

  async createApprovalForInterruptedTool(input: {
    workspaceId: string;
    userId: string;
    toolName: string;
    args: Record<string, unknown>;
    toolCallId: string;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.execute",
    });
    const installs = await listWorkspaceMcpInstalls({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
    });
    // input.toolName is the LangChain tool name from the interrupt; resolve it
    // with the same matcher discovery uses so camelCase/non-slug-safe tools
    // aren't left un-approvable (which would hard-fail the turn).
    let install: (typeof installs)[number] | undefined;
    // id is null for a synthesized (no-DB-record) tool; the fields below are all
    // that the confirmation/action-run need — never the id.
    let tool:
      (Omit<WorkspaceMcpToolRecord, "id"> & { id: string | null }) | undefined;
    for (const candidate of installs) {
      const match = findInstallToolByLangChainName(candidate, input.toolName);
      if (match) {
        install = candidate;
        tool = match;
        break;
      }
    }
    if (!install || !tool) {
      // No stored tool record (the server added a tool since the last test, or a
      // fresh federated install). Locate the owning install by its sanitized
      // server key and synthesize an unknown-risk tool record so the call can
      // still be approved, instead of hard-failing the turn with a 500.
      const owner = installs.find((candidate) =>
        input.toolName.startsWith(`mcp__${langChainMcpServerKey(candidate)}__`),
      );
      if (!owner) {
        return null;
      }
      const serverToolName = stripLangChainMcpToolPrefix({
        serverKey: langChainMcpServerKey(owner),
        toolName: input.toolName,
      });
      install = owner;
      tool = {
        id: null,
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        installId: owner.id,
        serverToolName,
        normalizedToolName: input.toolName,
        title: serverToolName,
        description: null,
        inputSchema: {},
        outputSchema: null,
        annotations: {},
        risk: "unknown",
        enabled: true,
        lastDiscoveredHash: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    const requestJson = redactMcpSecrets(input.args) as Record<string, unknown>;
    const action = await createMcpActionRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: install.id,
      toolId: tool.id,
      serverToolName: tool.serverToolName,
      normalizedToolName: tool.normalizedToolName,
      // Never the manifest's self-asserted risk: an unverified install or a
      // synthesized tool is forced to require approval.
      risk: effectiveMcpRisk({ install, tool }),
      status: "proposed",
      requestJson,
      requestPreview: buildMcpRequestPreview({
        install,
        tool: tool as WorkspaceMcpToolRecord,
        args: requestJson,
      }),
      idempotencyKey: input.toolCallId,
    });
    return mcpConfirmationPayload({
      action,
      install,
      tool: tool as WorkspaceMcpToolRecord,
      toolCallId: input.toolCallId,
    });
  }

  async respondToApproval(input: {
    workspaceId: string;
    userId: string;
    confirmationId: string;
    confirmation?: ToolConfirmationRequest;
    decision: "approve" | "reject";
    editedArgs?: Record<string, unknown>;
    note?: string;
  }) {
    const { workspace } = await requireMcpWorkspace({
      workspaceId: input.workspaceId,
      userId: input.userId,
      permission: "mcp.execute",
    });
    const action = await findMcpActionRun({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      actionRunId: input.confirmationId,
    });
    if (!action) {
      throw new McpError(
        404,
        "MCP_CONFIRMATION_NOT_FOUND",
        "MCP confirmation request not found",
      );
    }
    if (action.status !== "proposed") {
      throw new McpError(
        409,
        "MCP_CONFIRMATION_INVALID_STATE",
        "Only proposed MCP confirmations can be approved or rejected",
      );
    }
    const install = await findWorkspaceMcpInstall({
      teamId: workspace.organizationId,
      workspaceId: workspace.id,
      installId: action.installId,
    });
    if (!install) {
      throw new McpError(404, "MCP_TOOL_NOT_FOUND", "MCP tool not found");
    }
    // Match by toolId when the action run has one; a synthesized (server-added)
    // tool has none, so fall back to the server tool name and finally
    // reconstruct a minimal record from the action run itself — an approval for
    // a tool with no stored row must still resolve rather than 404.
    const tool: WorkspaceMcpToolRecord =
      install.tools.find((candidate) =>
        action.toolId
          ? candidate.id === action.toolId
          : candidate.serverToolName === action.serverToolName,
      ) ??
      ({
        id: action.toolId,
        teamId: action.teamId,
        workspaceId: action.workspaceId,
        installId: action.installId,
        serverToolName: action.serverToolName,
        normalizedToolName: action.normalizedToolName,
        title: action.serverToolName,
        description: null,
        inputSchema: {},
        outputSchema: null,
        annotations: {},
        risk: action.risk,
        enabled: true,
        lastDiscoveredHash: null,
        createdAt: action.createdAt,
        updatedAt: action.updatedAt,
      } as WorkspaceMcpToolRecord);
    if (input.decision === "reject") {
      const rejected =
        (await updateMcpActionRun({
          teamId: workspace.organizationId,
          workspaceId: workspace.id,
          actionRunId: action.id,
          status: "rejected",
          approvedBy: input.userId,
          errorMessage: input.note ?? null,
        })) ?? action;
      return {
        confirmation: mcpConfirmationPayload({
          action: rejected,
          install,
          tool,
        }),
        resume: {
          decisions: [
            {
              type: "reject" as const,
              message:
                input.note ?? "User rejected the MCP action in SourceWeft.",
            },
          ],
        },
      };
    }
    const approved =
      (await updateMcpActionRun({
        teamId: workspace.organizationId,
        workspaceId: workspace.id,
        actionRunId: action.id,
        status: "approved",
        requestJson: input.editedArgs ?? action.requestJson,
        requestPreview: buildMcpRequestPreview({
          install,
          tool,
          args: input.editedArgs ?? action.requestJson,
        }),
        approvedBy: input.userId,
      })) ?? action;
    // When the user edited the args, the resume decision must carry them as an
    // "edit" so the interrupted tool re-executes with the edited args. A plain
    // "approve" would re-run the model's ORIGINAL args while the audit record
    // above claims the edited ones ran. Mirrors the sandbox confirmation path.
    //
    // The resume target is ALWAYS reconstructed server-side from the DB-approved
    // install+tool — never taken from the client-submitted confirmation. The
    // payload we emit carries the lossy normalizedToolName (which wouldn't match
    // the bound `mcp__<serverKey>__<serverToolName>`), and trusting the client
    // would also let it redirect the edit to a different tool than the one the
    // action run records as approved.
    const editedToolName = `mcp__${langChainMcpServerKey(install)}__${tool.serverToolName}`;
    const resumeDecision = input.editedArgs
      ? {
          type: "edit" as const,
          editedAction: { name: editedToolName, args: input.editedArgs },
        }
      : { type: "approve" as const };
    return {
      confirmation: mcpConfirmationPayload({ action: approved, install, tool }),
      resume: {
        decisions: [resumeDecision],
      },
    };
  }
}

export const mcpService = new McpService();
