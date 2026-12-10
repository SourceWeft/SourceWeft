import type {
  BrowserAction,
  BrowserErrorCode,
} from "@sourceweft/contracts/browser";

/**
 * Which sites browser control may use (Issue #810), and the question asked in a
 * window of the extension's own before a new one. Nothing here logs: addresses
 * can carry secrets.
 */
export const SITE_ANSWER_TIMEOUT_MS = 150_000;
export const PROMPT_VIEW_MESSAGE = "sourceweft:site-prompt:view";
export const PROMPT_ANSWER_MESSAGE = "sourceweft:site-prompt:answer";

export type SiteDecision = "allow" | "ask" | "blocked" | "restricted";
export type SiteAnswer = "once" | "site" | "deny";
export type SiteOutcome = SiteAnswer | "timeout";

/** What one decision is made against. */
export type SiteStore = {
  /** SourceWeft's own web and API origins. */
  ownOrigins: readonly string[];
  /** Built in and the user's own; each covers its subdomains. */
  blockedHosts: readonly string[];
  /** Origins always allowed, and those allowed once in this thread. */
  allowedOrigins: readonly string[];
  /** The user chose not to be asked. Blocked and restricted still hold. */
  skipAsking?: boolean;
};

const bare = (host: string) => host.toLowerCase().replace(/\.+$/, "");
const stripWww = (host: string) => host.replace(/^www\./, "");

function webUrl(address: string): URL | null {
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** Scheme, host and port, the host without a trailing dot. */
const originOf = (url: URL) =>
  `${url.protocol}//${bare(url.hostname)}${url.port ? `:${url.port}` : ""}`;

/** Chrome keeps extensions out of its store. */
const isWebStore = (url: URL) =>
  bare(url.hostname) === "chromewebstore.google.com" ||
  (bare(url.hostname) === "chrome.google.com" &&
    url.pathname.startsWith("/webstore"));

/**
 * Own by host and port, under either scheme and with or without a `www.`. Not
 * by host alone: that would restrict every port of a local build, where the web
 * and API share `localhost` and only the port tells them apart.
 */
function isOwnHost(url: URL, ownOrigins: readonly string[]): boolean {
  const host = stripWww(bare(url.hostname));
  return ownOrigins.some((entry) => {
    const own = webUrl(entry);
    return (
      !!own && stripWww(bare(own.hostname)) === host && own.port === url.port
    );
  });
}

export function siteDecision(address: string, store: SiteStore): SiteDecision {
  const url = webUrl(address);
  if (!url || isWebStore(url)) return "restricted";
  const origin = originOf(url);
  // The agent must not use the account that drives it.
  if (isOwnHost(url, store.ownOrigins)) return "restricted";
  const host = bare(url.hostname);
  const blocked = store.blockedHosts.some((entry) => {
    const name = bare(entry);
    return host === name || host.endsWith(`.${name}`);
  });
  if (blocked) return "blocked";
  return store.skipAsking || store.allowedOrigins.includes(origin)
    ? "allow"
    : "ask";
}

/** The host to block for what the user typed, or null if it names none. */
export function blockedHostFrom(input: string): string | null {
  const typed = input.trim().replace(/^\*\./, "");
  if (!typed || /\s/.test(typed)) return null;
  // "host:port" parses as a scheme, so only "//" or a known one counts as such.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(\/\/|[^0-9])/i.test(typed);
  const url = webUrl(hasScheme ? typed : `http://${typed}`);
  const host = url ? bare(url.hostname) : "";
  return host && !host.includes("*") ? host : null;
}

export type PromptView = {
  url: string;
  origin: string;
  action: BrowserAction;
};

export type PromptDeps = {
  /** Opens the permission page for a request; resolves the window's id. */
  openWindow(requestId: string): Promise<number>;
  closeWindow(windowId: number): Promise<void>;
  /** Must not repeat across worker restarts. */
  randomId(): string;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

type Prompt = {
  id: string;
  key: string;
  view: PromptView;
  windowId?: number;
  timer?: unknown;
  waiting: Set<(outcome: SiteOutcome) => void>;
};

/**
 * The questions now open, held in memory only: after a worker restart a window
 * still on screen names a request nothing knows, so its answer grants nothing.
 */
export function createSitePrompts(deps: PromptDeps) {
  const byKey = new Map<string, Prompt>();
  const byId = new Map<string, Prompt>();
  /** Windows closed while some window's id was still unknown. */
  const closedEarly = new Set<number>();
  let opening = 0;

  const close = (windowId: number) =>
    void deps.closeWindow(windowId).catch(() => undefined);

  function settle(prompt: Prompt, outcome: SiteOutcome) {
    if (byId.get(prompt.id) !== prompt) return;
    byId.delete(prompt.id);
    byKey.delete(prompt.key);
    deps.clearTimeout(prompt.timer);
    if (prompt.windowId !== undefined) close(prompt.windowId);
    for (const resolve of prompt.waiting) resolve(outcome);
  }

  async function show(prompt: Prompt) {
    opening += 1;
    try {
      const windowId = await deps.openWindow(prompt.id);
      if (byId.get(prompt.id) !== prompt) close(windowId);
      else if (closedEarly.has(windowId)) settle(prompt, "deny");
      else prompt.windowId = windowId;
    } catch {
      // Nobody could be asked, so nothing is allowed.
      settle(prompt, "deny");
    } finally {
      opening -= 1;
      if (!opening) closedEarly.clear();
    }
  }

  /** The request, if it is open and `windowId` is the window it was shown in. */
  function shownIn(requestId: string, windowId: number) {
    const prompt = byId.get(requestId);
    if (!prompt) return null;
    const known = prompt.windowId;
    return known === undefined || known === windowId ? prompt : null;
  }

  return {
    /** One window per thread and origin; later requests wait on the same one. */
    ask(
      threadId: string,
      view: PromptView,
      signal: AbortSignal,
    ): Promise<SiteOutcome> {
      if (signal.aborted) return Promise.resolve("deny");
      const key = JSON.stringify([threadId, view.origin]);
      let prompt = byKey.get(key);
      const fresh = !prompt;
      if (!prompt) {
        const created: Prompt = {
          id: deps.randomId(),
          key,
          view,
          waiting: new Set(),
        };
        created.timer = deps.setTimeout(
          () => settle(created, "timeout"),
          SITE_ANSWER_TIMEOUT_MS,
        );
        byKey.set(key, created);
        byId.set(created.id, created);
        prompt = created;
      }
      const shared = prompt;
      const outcome = new Promise<SiteOutcome>((resolve) => {
        const abort = () => {
          shared.waiting.delete(done);
          // The window closes once no call is left waiting on it.
          if (!shared.waiting.size) settle(shared, "deny");
          resolve("deny");
        };
        const done = (value: SiteOutcome) => {
          signal.removeEventListener("abort", abort);
          resolve(value);
        };
        shared.waiting.add(done);
        signal.addEventListener("abort", abort, { once: true });
      });
      if (fresh) void show(shared);
      return outcome;
    },
    view: (requestId: string, windowId: number): PromptView | null =>
      shownIn(requestId, windowId)?.view ?? null,
    /** False if that window has no open request of this id. */
    answer(requestId: string, windowId: number, answer: SiteAnswer) {
      const prompt = shownIn(requestId, windowId);
      if (!prompt) return false;
      // Known from here on, so that settling closes the window.
      prompt.windowId = windowId;
      settle(prompt, answer);
      return true;
    },
    windowClosed(windowId: number) {
      for (const prompt of byId.values())
        if (prompt.windowId === windowId) {
          prompt.windowId = undefined;
          settle(prompt, "deny");
          return;
        }
      if (opening) closedEarly.add(windowId);
    },
  };
}

export type SitePrompts = ReturnType<typeof createSitePrompts>;

type PromptSender = {
  id?: string;
  url?: string;
  frameId?: number;
  tab?: { windowId: number };
};

/**
 * A message to the worker from the permission page. Anything else, including
 * every content script and other page, gets undefined: no reply and no effect.
 */
export function handlePromptMessage(
  prompts: SitePrompts,
  message: unknown,
  sender: PromptSender,
  own: { extensionId: string; pageUrl: string },
): { view: PromptView | null } | { accepted: boolean } | undefined {
  const { type, request, answer } = (message ?? {}) as Record<string, unknown>;
  if (typeof request !== "string") return;
  if (sender.id !== own.extensionId || !sender.url || !sender.tab) return;
  if (sender.frameId) return;
  // The page may speak only for the request in its own address.
  const [page, query] = sender.url.split("?");
  if (page !== own.pageUrl) return;
  if (new URLSearchParams(query).get("request") !== request) return;
  const { windowId } = sender.tab;
  if (type === PROMPT_VIEW_MESSAGE)
    return { view: prompts.view(request, windowId) };
  if (
    type === PROMPT_ANSWER_MESSAGE &&
    (answer === "once" || answer === "site" || answer === "deny")
  )
    return { accepted: prompts.answer(request, windowId, answer) };
}

/** Asks about the address's origin. An abort closes the question and resolves
 * "deny"; the caller reads the reason from its signal. */
export function requestSiteAccess(
  address: string,
  action: BrowserAction,
  signal: AbortSignal,
  context: { threadId: string; prompts: SitePrompts },
): Promise<SiteOutcome> {
  const url = webUrl(address);
  if (!url) return Promise.resolve("deny");
  return context.prompts.ask(
    context.threadId,
    { url: url.href, origin: originOf(url), action },
    signal,
  );
}

export type SiteAccessDeps = {
  prompts: SitePrompts;
  ownOrigins: readonly string[];
  builtInBlocked: readonly string[];
  readMode(): Promise<"ask" | "skip">;
  readSites(): Promise<{ allowed: string[]; blocked: string[] }>;
  readOnceSites(threadId: string): Promise<string[]>;
  allowSiteOnce(threadId: string, origin: string): Promise<void>;
  allowSite(origin: string): Promise<void>;
};

export async function loadSiteStore(
  threadId: string,
  deps: SiteAccessDeps,
): Promise<SiteStore> {
  const sites = await deps.readSites();
  return {
    ownOrigins: deps.ownOrigins,
    blockedHosts: [...deps.builtInBlocked, ...sites.blocked],
    allowedOrigins: [...sites.allowed, ...(await deps.readOnceSites(threadId))],
    skipAsking: (await deps.readMode()) === "skip",
  };
}

export type SiteCheck =
  { ok: true } | { ok: false; errorCode: BrowserErrorCode };

/**
 * The whole check of one address for a thread: decides, asks if needed and
 * remembers the grant. Call it before acting on a page and again with the
 * address the page ended on; unless that is ok, return nothing read from it.
 * `signal` must be the call's: its reason is the error code of an abort.
 */
export async function checkSiteAccess(
  target: { threadId: string; action: BrowserAction; url: string },
  signal: AbortSignal,
  deps: SiteAccessDeps,
): Promise<SiteCheck> {
  const { threadId, action, url } = target;
  const refuse = (errorCode: BrowserErrorCode): SiteCheck => ({
    ok: false,
    errorCode,
  });
  const aborted = () => refuse(signal.reason as BrowserErrorCode);
  const decide = async () =>
    siteDecision(url, await loadSiteStore(threadId, deps));

  if (signal.aborted) return aborted();
  let decision = await decide();
  if (decision === "ask") {
    const outcome = await requestSiteAccess(url, action, signal, {
      threadId,
      prompts: deps.prompts,
    });
    if (signal.aborted) return aborted();
    if (outcome === "timeout") return refuse("PERMISSION_TIMEOUT");
    if (outcome === "deny") return refuse("NOT_ALLOWED");
    const origin = originOf(new URL(url));
    if (outcome === "once") await deps.allowSiteOnce(threadId, origin);
    else await deps.allowSite(origin);
    // Decided afresh: the user may have blocked the site meanwhile.
    decision = await decide();
  }
  if (signal.aborted) return aborted();
  if (decision === "allow") return { ok: true };
  if (decision === "blocked") return refuse("SITE_BLOCKED");
  if (decision === "restricted") return refuse("RESTRICTED_PAGE");
  return refuse("NOT_ALLOWED");
}
