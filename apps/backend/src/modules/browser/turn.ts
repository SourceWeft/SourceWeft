import { and, eq, isNull } from "drizzle-orm";
import {
  browserDevices,
  db,
  threadBrowserBindings,
  threads,
} from "@sourceweft/db";
import type { ThreadOrigin } from "@sourceweft/contracts";
import {
  AGENT_TOOL_NAMES,
  agentToolNamesRequiringModelProvider,
} from "@sourceweft/agent-tool-registry";
import { isHostOwnedThreadOrigin } from "../threads/thread/host-owned";
import { endBrowserRun } from "./calls";

/**
 * Per-turn browser facts for the agent assembly (Issue #810): whether the
 * browser tools may bind, and whether outward-sending tools must be gated this
 * turn. Nothing here is chosen by the model.
 */

type BrowserTurnThread = {
  id: string;
  createdBy: string | null;
  visibility: "private" | "workspace" | "public_link";
  parentThreadId: string | null;
  origin: ThreadOrigin;
};

export type BrowserTurn = {
  /**
   * The device the read-only browser tools should run against, or null when
   * this turn may not use a browser. Only set when every binding condition
   * holds at turn time — the actor is the creator and binding user, the chat is
   * still private and top-level, the origin is not scheduled/host-owned, and
   * the turn is attended and not a replace-tools turn.
   */
  boundDeviceId: string | null;
  /**
   * True when this is a "browser turn" for the outward-tool gate: the chat has
   * a browser selected OR `threads.browser_used_at` is set. Decided once per
   * turn, independent of who the actor is, so a shared or scheduled follow-up
   * on a chat that touched a browser still gates outward sends.
   */
  isBrowserTurn: boolean;
};

async function loadBrowserTurnState(threadId: string): Promise<{
  usedAt: Date | null;
  bindingUserId: string | null;
  deviceId: string | null;
  deviceRevoked: boolean;
} | null> {
  const [row] = await db
    .select({
      usedAt: threads.browserUsedAt,
      bindingUserId: threadBrowserBindings.userId,
      deviceId: browserDevices.id,
      revokedAt: browserDevices.revokedAt,
    })
    .from(threads)
    .leftJoin(
      threadBrowserBindings,
      eq(threadBrowserBindings.threadId, threads.id),
    )
    .leftJoin(
      browserDevices,
      eq(browserDevices.id, threadBrowserBindings.deviceId),
    )
    .where(eq(threads.id, threadId))
    .limit(1);
  if (!row) return null;
  return {
    usedAt: row.usedAt ?? null,
    bindingUserId: row.bindingUserId ?? null,
    deviceId: row.deviceId ?? null,
    deviceRevoked: row.revokedAt !== null,
  };
}

type BrowserTurnState = {
  usedAt: Date | null;
  bindingUserId: string | null;
  deviceId: string | null;
  deviceRevoked: boolean;
};

/**
 * The pure binding/gating decision, given the loaded state. Separated from the
 * DB read so the whole eligibility matrix is testable without a database.
 */
export function computeBrowserTurn(
  state: BrowserTurnState | null,
  input: {
    userId: string;
    thread: BrowserTurnThread;
    unattended: boolean;
    replaceTools: boolean;
  },
): BrowserTurn {
  if (!state) return { boundDeviceId: null, isBrowserTurn: false };
  const { userId, thread } = input;

  const isBrowserTurn = state.usedAt !== null || state.bindingUserId !== null;

  // A binding row is not proof: the chat must still be private and top-level,
  // the actor must be the creator and the binding's owner, the origin must be
  // an ordinary chat, and nobody-present / replace-tools turns never bind.
  const eligible =
    !input.unattended &&
    !input.replaceTools &&
    thread.createdBy === userId &&
    thread.visibility === "private" &&
    thread.parentThreadId === null &&
    thread.origin !== "scheduled" &&
    !isHostOwnedThreadOrigin(thread.origin);

  const boundDeviceId =
    eligible &&
    state.bindingUserId === userId &&
    state.deviceId !== null &&
    !state.deviceRevoked
      ? state.deviceId
      : null;

  return { boundDeviceId, isBrowserTurn };
}

export async function resolveBrowserTurn(input: {
  userId: string;
  thread: BrowserTurnThread;
  unattended: boolean;
  replaceTools: boolean;
}): Promise<BrowserTurn> {
  const state = await loadBrowserTurnState(input.thread.id);
  return computeBrowserTurn(state, input);
}

/** Record `threads.browser_used_at` on the first successful browser call of any
 * action. Idempotent — only the first write sticks. Best-effort at the caller. */
export async function markBrowserUsed(threadId: string): Promise<void> {
  await db
    .update(threads)
    .set({ browserUsedAt: new Date() })
    .where(and(eq(threads.id, threadId), isNull(threads.browserUsedAt)));
}

/**
 * Tell the extension the run is over for a chat that is bound to a browser, so
 * it cleans up its tabs. Best-effort: a chat with no binding does nothing, and
 * a failure never changes the run's outcome (the caller swallows it).
 */
export async function endBrowserRunForThread(threadId: string): Promise<void> {
  const [row] = await db
    .select({ deviceId: threadBrowserBindings.deviceId })
    .from(threadBrowserBindings)
    .where(eq(threadBrowserBindings.threadId, threadId))
    .limit(1);
  if (row?.deviceId) await endBrowserRun(row.deviceId, threadId);
}

/**
 * The tools that send data off the SourceWeft server and so need the person's
 * approval on a browser turn, overriding any "allow"/remembered/"always allow"
 * setting and skipping the standing trust-rule gate: web fetch/search, image
 * generation, the sandbox tools that reach outward, every MCP tool, and the
 * connector *read* actions (writes already gate). Only those actually bound
 * this turn are returned; a denied tool is never bound and so never appears.
 *
 * Sandbox: `execute` runs commands in the (possibly networked) provider sandbox
 * and `prepare_sandbox_workspace` pushes workfile content — which may hold
 * page-derived text — into that external sandbox, so both are gated. They are
 * baseline-toolkit tools the host may name. `collect_sandbox_outputs` only
 * pulls results back into SourceWeft, so it is deliberately not gated here.
 */
export function browserOutwardToolNames(input: {
  boundToolNames: Iterable<string>;
  mcpToolNames: Iterable<string>;
  connectorReadToolNames: Iterable<string>;
}): Set<string> {
  // web_fetch / web_search / the sandbox tools are the agent's baseline access,
  // so the host may name them. Tools that call an external model provider are
  // pluggable capabilities — the host must not name them (the AGENT_TOOL_NAMES
  // boundary guard), so they are found by their declared model-provider
  // requirement. Every such tool (image generation, narration/TTS, vision
  // validators, …) sends its input out to a provider, so all of them are gated,
  // not only the first image tool.
  const modelProviderTools = agentToolNamesRequiringModelProvider();
  const outward = new Set<string>([
    AGENT_TOOL_NAMES.webFetch,
    AGENT_TOOL_NAMES.webSearch,
    ...modelProviderTools,
    AGENT_TOOL_NAMES.execute,
    AGENT_TOOL_NAMES.prepareSandboxWorkspace,
    ...input.mcpToolNames,
    ...input.connectorReadToolNames,
  ]);
  const bound = new Set(input.boundToolNames);
  const gated = new Set<string>();
  for (const name of outward) if (bound.has(name)) gated.add(name);
  return gated;
}

/**
 * Connector WRITE tools bound this turn. They already interrupt through their
 * own connector approval card (they are in `connectorInterruptOn`), so they are
 * deliberately NOT returned by {@link browserOutwardToolNames} and NOT given the
 * generic browser outward gate. But the one standing bypass — an agent-tool
 * trust rule ("remember"/"always allow") — could still auto-approve a write
 * (e.g. a mail send) without the person seeing that card. On a browser turn the
 * trust gate must be suppressed for them too, so they join the gated-name set
 * (trust suppression only). Off a browser turn this is empty: a trust rule may
 * auto-approve a connector write exactly as before.
 */
export function browserConnectorWriteToolNames(input: {
  isBrowserTurn: boolean;
  connectorActionToolNames: Iterable<string>;
  connectorInterruptToolNames: Iterable<string>;
  boundToolNames: Iterable<string>;
}): Set<string> {
  if (!input.isBrowserTurn) return new Set<string>();
  const interrupts = new Set(input.connectorInterruptToolNames);
  const bound = new Set(input.boundToolNames);
  const result = new Set<string>();
  for (const name of input.connectorActionToolNames) {
    if (interrupts.has(name) && bound.has(name)) result.add(name);
  }
  return result;
}

export const BROWSER_OUTWARD_APPROVAL_DESCRIPTION =
  "This chat drives the person's own browser, so the pages it reads are " +
  "private to them. Sending any of it outward — a web search or fetch, image " +
  "generation, an MCP tool, or a connector read — needs the person's approval " +
  "each time, however this tool was set up.";

export type BrowserOutwardInterruptConfig = {
  allowedDecisions: Array<"approve" | "reject">;
  description: string;
};

/** interruptOn entries that force a human decision for the outward tools on a
 * browser turn. Added on top of the turn's gates, so a tool normally allowed
 * (or remembered / "always allow") still interrupts. */
export function browserOutwardInterruptConfigs(
  names: Iterable<string>,
): Record<string, BrowserOutwardInterruptConfig> {
  const configs: Record<string, BrowserOutwardInterruptConfig> = {};
  for (const name of names) {
    configs[name] = {
      allowedDecisions: ["approve", "reject"],
      description: BROWSER_OUTWARD_APPROVAL_DESCRIPTION,
    };
  }
  return configs;
}
