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
  agentToolNamesMutatingMemory,
  agentToolNamesRequiringModelProvider,
  agentToolNamesWritingWorkfiles,
} from "@sourceweft/agent-tool-registry";
import { isHostOwnedThreadOrigin } from "../threads/thread/host-owned";
import { findActiveShareByTarget } from "../sharing/store";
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
  /** Whether a browser may be used in this chat by this person this turn,
   * chosen or not: every binding condition except the choice itself. */
  eligible: boolean;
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

/**
 * Whether a thread has been near a browser for the outward-gate signal: a
 * browser selected OR used. Read for the ROOT thread when a turn runs on a
 * sub-agent child chat, so the child inherits the gate (Issue #810, I6).
 */
async function threadHasBrowserSignal(threadId: string): Promise<boolean> {
  const [row] = await db
    .select({
      usedAt: threads.browserUsedAt,
      bindingUserId: threadBrowserBindings.userId,
    })
    .from(threads)
    .leftJoin(
      threadBrowserBindings,
      eq(threadBrowserBindings.threadId, threads.id),
    )
    .where(eq(threads.id, threadId))
    .limit(1);
  if (!row) return false;
  return row.usedAt !== null || row.bindingUserId !== null;
}

/**
 * The chat view's remote-image guard signal for a thread, given its own browser
 * signal and (for a sub-agent child chat) its root chat's. Same rule as the
 * outward gate's `isBrowserTurn` (a browser selected OR used, inherited through
 * the root), kept pure so the whole matrix — including the child-thread case —
 * is testable without a database (Issue #810, I3).
 */
export function computeThreadBrowserGuard(input: {
  ownSignal: boolean;
  rootSignal: boolean;
}): boolean {
  return input.ownSignal || input.rootSignal;
}

/**
 * Whether the chat view must gate remote markdown images for this thread: the
 * same browser signal the outward gate uses, resolved through the ROOT thread
 * for a sub-agent child chat, so a standalone child-thread view of a browser
 * chat is guarded too. A boolean the message-list read returns to every viewer
 * allowed to see the thread; it leaks nothing else (Issue #810, I3).
 */
export async function threadBrowserGuardSignal(thread: {
  id: string;
  parentThreadId: string | null;
}): Promise<boolean> {
  const [ownSignal, rootSignal] = await Promise.all([
    threadHasBrowserSignal(thread.id),
    thread.parentThreadId !== null
      ? threadHasBrowserSignal(thread.parentThreadId)
      : Promise.resolve(false),
  ]);
  return computeThreadBrowserGuard({ ownSignal, rootSignal });
}

type BrowserTurnState = {
  usedAt: Date | null;
  bindingUserId: string | null;
  deviceId: string | null;
  deviceRevoked: boolean;
  /** True when the chat has an active (unrevoked) share link, which keeps the
   * `private` visibility but opens content to anyone with the link. */
  hasShareLink: boolean;
  /** True when a browser is selected/used on the ROOT thread of a sub-agent
   * child chat (Issue #810, I6); false for a top-level thread. */
  rootBrowserTurn: boolean;
};

/**
 * Whether this person may use their own browser's content in this chat this
 * turn: they started the chat and are the one acting, someone is present, the
 * chat is private with no share link, top-level (not a sub-agent chat), an
 * ordinary chat (not scheduled, not host-owned), and its tools are not replaced
 * by a host. One rule for the browser tools (#810) and for reading the page
 * beside the side panel (#793), so the two can never drift apart.
 */
export function isPrivateAttendedTopLevelChat(input: {
  userId: string;
  thread: Pick<
    BrowserTurnThread,
    "createdBy" | "visibility" | "parentThreadId" | "origin"
  >;
  unattended: boolean;
  replaceTools: boolean;
  hasShareLink: boolean;
}): boolean {
  const { thread } = input;
  return (
    !input.unattended &&
    !input.replaceTools &&
    thread.createdBy === input.userId &&
    thread.visibility === "private" &&
    !input.hasShareLink &&
    thread.parentThreadId === null &&
    thread.origin !== "scheduled" &&
    !isHostOwnedThreadOrigin(thread.origin)
  );
}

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
  if (!state) {
    return { boundDeviceId: null, isBrowserTurn: false, eligible: false };
  }
  const { userId } = input;

  // The outward gate fires when THIS chat, or (for a sub-agent child chat) its
  // root chat, has a browser selected or used. A share link does NOT turn this
  // off — a chat that touched a browser must keep gating outward sends even
  // after it is shared.
  const isBrowserTurn =
    state.usedAt !== null || state.bindingUserId !== null || state.rootBrowserTurn;

  // A binding row is not proof: the chat must still be private (no share link)
  // and top-level, the actor must be the creator and the binding's owner, the
  // origin must be an ordinary chat, and nobody-present / replace-tools turns
  // never bind. A child chat never binds (parentThreadId check), so the browser
  // tools stay root-only even when the root chat drives one.
  const eligible = isPrivateAttendedTopLevelChat({
    ...input,
    hasShareLink: state.hasShareLink,
  });

  const boundDeviceId =
    eligible &&
    state.bindingUserId === userId &&
    state.deviceId !== null &&
    !state.deviceRevoked
      ? state.deviceId
      : null;

  return { boundDeviceId, isBrowserTurn, eligible };
}

export async function resolveBrowserTurn(input: {
  userId: string;
  thread: BrowserTurnThread;
  unattended: boolean;
  replaceTools: boolean;
}): Promise<BrowserTurn> {
  const [state, shareLink, rootBrowserTurn] = await Promise.all([
    loadBrowserTurnState(input.thread.id),
    findActiveShareByTarget({
      targetType: "thread",
      targetId: input.thread.id,
    }),
    // A user can post into a sub-agent child chat (origin "user",
    // parentThreadId set); its turn must inherit the root chat's browser gate.
    input.thread.parentThreadId !== null
      ? threadHasBrowserSignal(input.thread.parentThreadId)
      : Promise.resolve(false),
  ]);
  if (!state) {
    return {
      boundDeviceId: null,
      isBrowserTurn: rootBrowserTurn,
      eligible: false,
    };
  }
  return computeBrowserTurn(
    { ...state, hasShareLink: shareLink !== null, rootBrowserTurn },
    input,
  );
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

/**
 * The memory-mutating tools bound this turn, on a browser turn. `memory_save` /
 * `memory_forget` are `defaultPermission: "allow"`, so without this they would
 * run with no prompt — a page the agent is driving could silently write the
 * person's long-term memory. On a browser turn they are forced to a prompt
 * (joined to the outward gates) AND excluded from trust-rule auto-approval
 * (joined to the gated-name set). Off a browser turn this is empty, so memory
 * keeps its normal allow behavior. Only those actually bound are returned; a
 * memory-off turn binds none, so it is empty there too. (Issue #810, I2.)
 */
export function browserMemoryMutationToolNames(input: {
  isBrowserTurn: boolean;
  boundToolNames: Iterable<string>;
}): Set<string> {
  if (!input.isBrowserTurn) return new Set<string>();
  const memory = new Set(agentToolNamesMutatingMemory());
  const bound = new Set(input.boundToolNames);
  const result = new Set<string>();
  for (const name of memory) if (bound.has(name)) result.add(name);
  return result;
}

/**
 * Persistent-state writers bound this turn that already ask by default but
 * whose standing trust-rule auto-approval must be suppressed on a browser turn,
 * so a page's injected instructions cannot persist content without the prompt:
 * the working-file / artifact writers (declared `workfile_write`:
 * `write_file`, `edit_file`, `publish_artifact`) and `collect_sandbox_outputs`,
 * which materializes provider-sandbox outputs into the SourceWeft VFS. They are
 * trust-suppression only — they keep their own approval card and are NOT added
 * to the outward gates (unlike memory, which has no prompt of its own). The
 * memory tools are gated separately (see {@link browserMemoryMutationToolNames})
 * and connector writes by {@link browserConnectorWriteToolNames}; `execute` and
 * `prepare_sandbox_workspace` are already in the outward set. Off a browser turn
 * this is empty. (Issue #810, I2.)
 */
export function browserPersistentWriteToolNames(input: {
  isBrowserTurn: boolean;
  boundToolNames: Iterable<string>;
}): Set<string> {
  if (!input.isBrowserTurn) return new Set<string>();
  const writers = new Set<string>([
    ...agentToolNamesWritingWorkfiles(),
    AGENT_TOOL_NAMES.collectSandboxOutputs,
  ]);
  const bound = new Set(input.boundToolNames);
  const result = new Set<string>();
  for (const name of writers) if (bound.has(name)) result.add(name);
  return result;
}

export const BROWSER_OUTWARD_APPROVAL_DESCRIPTION =
  "This chat drives the person's own browser, so the pages it reads are " +
  "private to them. Acting on that content outside the chat needs the person's " +
  "approval each time, however this tool was set up — a web search or fetch, a " +
  "model-provider call such as image, audio or vision generation, a sandbox " +
  "command, an MCP tool, a connector, or saving to the person's long-term " +
  "memory.";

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
