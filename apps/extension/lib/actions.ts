import type {
  BrowserAction,
  BrowserErrorCode,
} from "@sourceweft/contracts/browser";
import type { Frame, RefTarget } from "./read-page";
import type { SiteCheck, SiteDecision, SiteStore } from "./site-policy";

/**
 * Runs one read-only browser action for a thread and reports the result, or an
 * error code, to the gateway (Issue #810). All browser access is injected, so
 * this file reads and changes no page itself: it decides, checks authorization
 * before and after, and honours the abort signal between steps.
 *
 * Page text is untrusted data. Nothing here logs a URL, page text or a
 * screenshot, and refs stay only in the in-memory store the deps provide.
 */

export type Reply =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; errorCode: BrowserErrorCode };

export type TabInfo = { tabId: number; url: string; title: string };

export type ReadResult = {
  text: string;
  page: number;
  pages: number;
  refs: Array<{ ref: string; target: RefTarget }>;
};

/** A controlled tab's record, as run-end cleanup sees it. */
export type TabRecord = {
  tabId: number;
  kind: "agent" | "handoff";
  usedAt: number;
};

export type ActionDeps = {
  /** True once the user stopped this thread; nothing the agent sends resumes it. */
  isStopped(threadId: string): Promise<boolean>;
  site: {
    check(
      target: { threadId: string; action: BrowserAction; url: string },
      signal: AbortSignal,
    ): Promise<SiteCheck>;
    store(threadId: string): Promise<SiteStore>;
    decide(url: string, store: SiteStore): SiteDecision;
  };
  tabs: {
    /** Not ok means no record, another thread's, or out of the agent group; ok
     * claims an unclaimed handed-over tab for this thread and marks it used. */
    resolve(
      tabId: number,
      threadId: string,
    ): Promise<{ ok: true } | { ok: false }>;
    /** This thread's tabs and unclaimed handed-over ones. */
    list(threadId: string): Promise<TabInfo[]>;
    /** Opens a background tab in the agent group at `url`, recorded for this
     * thread, and marks it used. */
    open(threadId: string, url: string): Promise<number>;
    /** Marks a tab handed off (kept past run end) and brings it forward. */
    handOff(tabId: number, threadId: string): Promise<void>;
    /** Resolves once the tab has settled on the page it was sent to, or after
     * a short limit, or when `signal` aborts. A tab just opened or moved
     * reports no address until then. */
    loaded(tabId: number, signal: AbortSignal): Promise<void>;
    info(tabId: number): Promise<TabInfo>;
  };
  session: {
    /** Attach with focus emulation, recovering a stale own attachment; throws
     * for a foreign debugger. */
    attach(tabId: number): Promise<void>;
    detach(tabId: number): Promise<void>;
    readTargets(tabId: number): Promise<Frame[]>;
    read(args: {
      tabId: number;
      page: number;
      frames: Frame[];
    }): Promise<ReadResult>;
    /** Any filled card, one-time-code or identity field in any frame. */
    sensitive(tabId: number, frames: Frame[]): Promise<boolean>;
    navigate(tabId: number, url: string): Promise<void>;
    /** The history entry one step `back`/`forward`, or null if there is none.
     * The id ties the check to the exact entry the navigation then goes to. */
    historyEntry(
      tabId: number,
      direction: "back" | "forward",
    ): Promise<{ id: number; url: string } | null>;
    historyGo(tabId: number, entryId: number): Promise<void>;
    scrollPage(tabId: number, direction: "up" | "down"): Promise<boolean>;
    /** Prove the ref still matches the element it was read from. */
    verifyRef(tabId: number, target: RefTarget): Promise<boolean>;
    scrollToRef(tabId: number, target: RefTarget): Promise<boolean>;
    /** PNG within the size limit, or null if it could not be met. */
    screenshot(tabId: number): Promise<string | null>;
  };
  refs: {
    remember(
      tabId: number,
      data: { url: string; map: Map<string, RefTarget> },
    ): void;
    recall(
      tabId: number,
    ): { url: string; map: Map<string, RefTarget> } | undefined;
  };
  wait(ms: number, signal: AbortSignal): Promise<void>;
  stop: {
    record(threadId: string): Promise<void>;
    unrecord(threadId: string): Promise<void>;
    abort(threadId: string): void;
    detachThreadTabs(threadId: string): Promise<void>;
  };
  cleanup: {
    list(threadId: string): Promise<TabRecord[]>;
    detach(tabId: number): Promise<void>;
    removeMarker(tabId: number): Promise<void>;
    closeTab(tabId: number): Promise<void>;
  };
};

const DEFAULT_WAIT_MS = 1_000;

const ok = (result: Record<string, unknown>): Reply => ({ ok: true, result });
const fail = (errorCode: BrowserErrorCode): Reply => ({ ok: false, errorCode });
const aborted = (signal: AbortSignal): Reply =>
  fail(signal.reason as BrowserErrorCode);

function httpUrl(address: string): URL | null {
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const originOnly = (address: string): string => {
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
};

/** Attach, mapping any failure (a foreign debugger, a gone tab) to NOT_ALLOWED
 * so the agent fails closed rather than acting on a page it does not control. */
async function attach(tabId: number, deps: ActionDeps): Promise<Reply | null> {
  try {
    await deps.session.attach(tabId);
    return null;
  } catch {
    return fail("NOT_ALLOWED");
  }
}

async function useTab(
  tabId: number,
  threadId: string,
  deps: ActionDeps,
): Promise<Reply | null> {
  const resolved = await deps.tabs.resolve(tabId, threadId);
  return resolved.ok ? null : fail("NOT_ALLOWED");
}

export async function runAction(
  call: {
    threadId: string;
    action: BrowserAction;
    args: Record<string, unknown>;
  },
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const { threadId, action, args } = call;
  if (signal.aborted) return aborted(signal);
  if (await deps.isStopped(threadId)) return fail("STOPPED_BY_USER");
  if (signal.aborted) return aborted(signal);

  switch (action) {
    case "tabs":
      return tabsAction(threadId, deps);
    case "navigate":
      return navigateAction(threadId, args, signal, deps);
    case "read":
      return readAction(threadId, args, signal, deps);
    case "scroll":
      return scrollAction(threadId, args, signal, deps);
    case "wait":
      return waitAction(threadId, args, signal, deps);
    case "screenshot":
      return screenshotAction(threadId, args, signal, deps);
    case "handoff":
      return handoffAction(threadId, args, deps);
    default:
      return fail("NOT_ALLOWED");
  }
}

async function tabsAction(threadId: string, deps: ActionDeps): Promise<Reply> {
  const list = await deps.tabs.list(threadId);
  const store = await deps.site.store(threadId);
  const tabs = list.map((tab) =>
    deps.site.decide(tab.url, store) === "allow"
      ? { tabId: tab.tabId, url: tab.url, title: tab.title }
      : // Not currently allowed: reveal only the origin, no title, never ask.
        { tabId: tab.tabId, url: originOnly(tab.url), title: "" },
  );
  return ok({ tabs });
}

async function navigateAction(
  threadId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const urlArg = typeof args.url === "string" ? args.url : undefined;
  const tabIdArg = typeof args.tabId === "number" ? args.tabId : undefined;
  const direction =
    args.direction === "back" || args.direction === "forward"
      ? args.direction
      : undefined;

  if (urlArg !== undefined) {
    // Only http(s) may open or move a tab.
    if (!httpUrl(urlArg)) return fail("RESTRICTED_PAGE");
    const before = await deps.site.check(
      { threadId, action: "navigate", url: urlArg },
      signal,
    );
    if (!before.ok) return before;
    if (signal.aborted) return aborted(signal);

    let tabId: number;
    if (tabIdArg === undefined) {
      tabId = await deps.tabs.open(threadId, urlArg);
    } else {
      tabId = tabIdArg;
      const notUsable = await useTab(tabId, threadId, deps);
      if (notUsable) return notUsable;
      const attachFail = await attach(tabId, deps);
      if (attachFail) return attachFail;
      if (signal.aborted) return aborted(signal);
      await deps.session.navigate(tabId, urlArg);
    }
    if (signal.aborted) return aborted(signal);
    return afterNavigate(threadId, tabId, signal, deps);
  }

  if (direction) {
    if (tabIdArg === undefined) return fail("NOT_ALLOWED");
    const notUsable = await useTab(tabIdArg, threadId, deps);
    if (notUsable) return notUsable;
    // Reading the history needs the debugger, so attach first; but a failed
    // check here must not leave it attached.
    const attachFail = await attach(tabIdArg, deps);
    if (attachFail) return attachFail;
    const guard = async (reply: Reply): Promise<Reply> => {
      await deps.session.detach(tabIdArg).catch(() => undefined);
      return reply;
    };
    if (signal.aborted) return guard(aborted(signal));

    const entry = await deps.session.historyEntry(tabIdArg, direction);
    if (!entry) return guard(fail("NOT_ALLOWED"));
    if (!httpUrl(entry.url)) return guard(fail("RESTRICTED_PAGE"));
    const before = await deps.site.check(
      { threadId, action: "navigate", url: entry.url },
      signal,
    );
    if (!before.ok) return guard(before);
    if (signal.aborted) return guard(aborted(signal));
    // Go to the very entry whose url was authorized, not a freshly derived one.
    await deps.session.historyGo(tabIdArg, entry.id);
    if (signal.aborted) return aborted(signal);
    return afterNavigate(threadId, tabIdArg, signal, deps);
  }

  return fail("NOT_ALLOWED");
}

/** After a navigation, re-check where the tab actually landed. */
async function afterNavigate(
  threadId: string,
  tabId: number,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  await deps.tabs.loaded(tabId, signal);
  if (signal.aborted) return aborted(signal);
  const info = await deps.tabs.info(tabId);
  const after = await deps.site.check(
    { threadId, action: "navigate", url: info.url },
    signal,
  );
  if (!after.ok) return after;
  return ok({ tabId, url: info.url, title: info.title });
}

async function readAction(
  threadId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const tabId = Number(args.tabId);
  const page = Number(args.page) || 1;
  const notUsable = await useTab(tabId, threadId, deps);
  if (notUsable) return notUsable;

  // Check the site before attaching, so a refusal never leaves the debugger on.
  const before = (await deps.tabs.info(tabId)).url;
  const first = await deps.site.check(
    { threadId, action: "read", url: before },
    signal,
  );
  if (!first.ok) return first;
  if (signal.aborted) return aborted(signal);

  const attachFail = await attach(tabId, deps);
  if (attachFail) return attachFail;
  if (signal.aborted) return aborted(signal);

  const store = await deps.site.store(threadId);
  const targets = await deps.session.readTargets(tabId);
  // A blocked or own subframe is left out; other cross-origin frames are read
  // under the page's own grant.
  const frames = targets.filter((frame) => {
    const decision = deps.site.decide(frame.url, store);
    return decision !== "blocked" && decision !== "restricted";
  });
  if (signal.aborted) return aborted(signal);

  const read = await deps.session.read({ tabId, page, frames });
  if (signal.aborted) return aborted(signal);

  const info = await deps.tabs.info(tabId);
  const after = await deps.site.check(
    { threadId, action: "read", url: info.url },
    signal,
  );
  if (!after.ok) return after;
  // Content from a page that has since moved is discarded.
  if (info.url !== before) return fail("STALE_REF");

  deps.refs.remember(tabId, {
    url: before,
    map: new Map(read.refs.map((entry) => [entry.ref, entry.target])),
  });
  return ok({
    url: before,
    title: info.title,
    text: read.text,
    page: read.page,
    pages: read.pages,
  });
}

async function scrollAction(
  threadId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const tabId = Number(args.tabId);
  const ref = typeof args.ref === "string" ? args.ref : undefined;
  const direction = args.direction === "up" ? "up" : "down";
  const notUsable = await useTab(tabId, threadId, deps);
  if (notUsable) return notUsable;

  // Check the site before attaching, so a refusal never leaves the debugger on.
  const before = (await deps.tabs.info(tabId)).url;
  const first = await deps.site.check(
    { threadId, action: "scroll", url: before },
    signal,
  );
  if (!first.ok) return first;
  if (signal.aborted) return aborted(signal);

  const attachFail = await attach(tabId, deps);
  if (attachFail) return attachFail;
  if (signal.aborted) return aborted(signal);

  let moved: boolean;
  if (ref) {
    const stored = deps.refs.recall(tabId);
    // Gone after a worker restart, read on another page, or a replaced element.
    if (!stored || stored.url !== before) return fail("STALE_REF");
    const target = stored.map.get(ref);
    if (!target) return fail("STALE_REF");
    if (!(await deps.session.verifyRef(tabId, target)))
      return fail("STALE_REF");
    if (signal.aborted) return aborted(signal);
    moved = await deps.session.scrollToRef(tabId, target);
  } else {
    moved = await deps.session.scrollPage(tabId, direction);
  }
  if (signal.aborted) return aborted(signal);

  const after = await deps.site.check(
    { threadId, action: "scroll", url: (await deps.tabs.info(tabId)).url },
    signal,
  );
  if (!after.ok) return after;
  return ok({ moved });
}

async function waitAction(
  threadId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const tabId = Number(args.tabId);
  const ms = typeof args.ms === "number" ? args.ms : DEFAULT_WAIT_MS;
  const notUsable = await useTab(tabId, threadId, deps);
  if (notUsable) return notUsable;
  if (signal.aborted) return aborted(signal);

  const before = (await deps.tabs.info(tabId)).url;
  const first = await deps.site.check(
    { threadId, action: "wait", url: before },
    signal,
  );
  if (!first.ok) return first;
  if (signal.aborted) return aborted(signal);

  await deps.wait(ms, signal);
  if (signal.aborted) return aborted(signal);

  const info = await deps.tabs.info(tabId);
  const after = await deps.site.check(
    { threadId, action: "wait", url: info.url },
    signal,
  );
  if (!after.ok) return after;
  return ok({ url: info.url, title: info.title });
}

async function screenshotAction(
  threadId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  deps: ActionDeps,
): Promise<Reply> {
  const tabId = Number(args.tabId);
  const notUsable = await useTab(tabId, threadId, deps);
  if (notUsable) return notUsable;

  // Check the site before attaching, so a refusal never leaves the debugger on.
  const before = (await deps.tabs.info(tabId)).url;
  const first = await deps.site.check(
    { threadId, action: "screenshot", url: before },
    signal,
  );
  if (!first.ok) return first;
  if (signal.aborted) return aborted(signal);

  const attachFail = await attach(tabId, deps);
  if (attachFail) return attachFail;
  if (signal.aborted) return aborted(signal);

  const store = await deps.site.store(threadId);
  const targets = await deps.session.readTargets(tabId);
  // A screenshot cannot leave a frame out, so a blocked or own subframe stops it.
  for (const frame of targets) {
    if (frame.url === before) continue;
    const decision = deps.site.decide(frame.url, store);
    if (decision === "blocked") return fail("SITE_BLOCKED");
    if (decision === "restricted") return fail("RESTRICTED_PAGE");
  }
  if (await deps.session.sensitive(tabId, targets))
    return fail("HANDOFF_REQUIRED");
  if (signal.aborted) return aborted(signal);

  const data = await deps.session.screenshot(tabId);
  if (data === null) return fail("RESULT_UNAVAILABLE");
  if (signal.aborted) return aborted(signal);

  const after = await deps.site.check(
    { threadId, action: "screenshot", url: (await deps.tabs.info(tabId)).url },
    signal,
  );
  if (!after.ok) return after;
  return ok({ mimeType: "image/png", data });
}

async function handoffAction(
  threadId: string,
  args: Record<string, unknown>,
  deps: ActionDeps,
): Promise<Reply> {
  const tabId = Number(args.tabId);
  const notUsable = await useTab(tabId, threadId, deps);
  if (notUsable) return notUsable;
  // No site check and no content: the user takes the page over.
  await deps.session.detach(tabId).catch(() => undefined);
  await deps.tabs.handOff(tabId, threadId);
  return ok({ tabId });
}

/** Record the stop, abort the thread's running calls, and detach its tabs. May
 * cover several threads when one debugger detach took down several tabs. */
export async function stopThreads(
  threadIds: string[],
  deps: ActionDeps,
): Promise<void> {
  for (const threadId of threadIds) {
    await deps.stop.record(threadId);
    deps.stop.abort(threadId);
    await deps.stop.detachThreadTabs(threadId);
  }
}

/** Only the user, on the control page, clears a stop. */
export async function resumeThread(
  threadId: string,
  deps: ActionDeps,
): Promise<void> {
  await deps.stop.unrecord(threadId);
}

/**
 * At run end, detach every one of the thread's tabs and remove their markers,
 * close the agent-opened intermediate tabs, and keep the most recently used
 * agent tab and every handed-over tab.
 */
export async function runEndCleanup(
  threadId: string,
  deps: ActionDeps,
): Promise<void> {
  const tabs = await deps.cleanup.list(threadId);
  const lastAgent = tabs
    .filter((tab) => tab.kind === "agent")
    .reduce<TabRecord | undefined>(
      (best, tab) => (!best || tab.usedAt >= best.usedAt ? tab : best),
      undefined,
    );
  for (const tab of tabs) {
    await deps.cleanup.detach(tab.tabId);
    await deps.cleanup.removeMarker(tab.tabId);
    const keep = tab.kind === "handoff" || tab.tabId === lastAgent?.tabId;
    if (!keep) await deps.cleanup.closeTab(tab.tabId);
  }
}
