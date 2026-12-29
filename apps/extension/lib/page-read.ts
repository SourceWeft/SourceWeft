import type {
  CaptureHostMessage,
  CurrentPageWant,
  PageReadKind,
  PageReadResultMessage,
  PageTitleMessage,
} from "@sourceweft/contracts";
import type { buildPageCapture } from "./capture-message";
import type { captureSupport } from "./capture-request";
import type { siteDecision } from "./site-policy";

/**
 * Reading the page a question was asked about, when the agent asks for it
 * (#793). The web app pins the tab in front when the person presses send; a
 * later read takes that tab, wherever it now is among the tabs, or nothing.
 * Nothing here touches the extension APIs or logs page content.
 */

/**
 * `captureConsent` in `storage.local`. 1 covered reading only when the person
 * pressed a button; 2 also covers the agent asking. Both let the buttons work.
 */
export const CONSENT_VERSION = 2;

/** What this version reads for the agent. */
export const PAGE_READ_SUPPORTED: readonly PageReadKind[] = ["text"];

/** Pins live in the panel's memory only; older ones fall away. */
export const MAX_PINS = 10;

export function consentAllows(
  stored: unknown,
  use: "manual" | "agent",
): boolean {
  if (use === "agent") return stored === CONSENT_VERSION;
  return stored === 1 || stored === CONSENT_VERSION;
}

export function captureHostMessage(): CaptureHostMessage {
  return {
    type: "sourceweft:capture-host",
    version: 1,
    pageRead: [...PAGE_READ_SUPPORTED],
  };
}

/** The tab in front when the person pressed. `url` is absent when the
 * extension could not see the address then (before all-sites access);
 * `navigation` is the tab's navigation mark at that moment. */
export type Pin = { tabId: number; url?: string; navigation?: number };

/**
 * Which tabs navigated since a mark, from `tabs.onUpdated`. Chrome reports a
 * load starting (`status: "loading"`) without any host permission, so a tab
 * whose address was hidden at the pin can still be shown to be on the same
 * page. Kept in the panel's memory only.
 */
export function createNavigationLog() {
  let latest = 0;
  const last = new Map<number, number>();
  return {
    /** Feed every `tabs.onUpdated` change here. */
    seen(tabId: number, change: { status?: string; url?: string }) {
      if (change.status === "loading" || change.url !== undefined) {
        last.set(tabId, ++latest);
      }
    },
    /** Taken when send is pressed, before the tab is even looked up. */
    mark: (): number => latest,
    since: (tabId: number, mark: number): boolean =>
      (last.get(tabId) ?? 0) > mark,
    forget(tabId: number) {
      last.delete(tabId);
    },
  };
}

export function createPins<T = Pin>(limit = MAX_PINS) {
  const pins = new Map<string, T>();
  return {
    add(pinId: string, pin: T) {
      pins.delete(pinId);
      pins.set(pinId, pin);
      while (pins.size > limit) pins.delete(pins.keys().next().value!);
    },
    get: (pinId: string): T | undefined => pins.get(pinId),
  };
}

export type PageReadRequest = {
  id: string;
  pinId: string;
  want: CurrentPageWant;
};

export type PageReadStatus = PageReadResultMessage["status"];

export type PageReadDeps = {
  rules: {
    captureSupport: typeof captureSupport;
    buildPageCapture: typeof buildPageCapture;
    siteDecision: typeof siteDecision;
  };
  pin: (pinId: string) => Promise<Pin | undefined>;
  /** The stored consent version, whatever it holds. */
  consent: () => Promise<unknown>;
  /** Asks for the current consent in the extension's own interface and
   * remembers a yes. */
  askConsent: () => Promise<boolean>;
  /** Whether the all-sites permission is held, asking for it if not. */
  allSites: () => Promise<boolean>;
  /** Null when the tab is gone. `url` is absent when its address is hidden. */
  tab: (tabId: number) => Promise<{ url?: string; title?: string } | null>;
  /** SourceWeft's own origins, and the hosts blocked: built in and the
   * person's own. */
  sites: () => Promise<{
    ownOrigins: readonly string[];
    blockedHosts: readonly string[];
  }>;
  siteApproved: (origin: string) => Promise<boolean>;
  /** Asks in the extension's own interface, and remembers a yes. */
  askSite: (origin: string) => Promise<boolean>;
  /** Whether the tab navigated since the pin's navigation mark. */
  navigatedSince: (tabId: number, mark: number) => boolean | Promise<boolean>;
  /** Runs the extraction script in the tab; it need not be in front. */
  read: (tabId: number) => Promise<{
    url: string;
    title: string;
    selection: string;
    articleText: string;
  }>;
};

const withoutHash = (url: string) => url.split("#")[0];

type SiteRules = Pick<PageReadDeps, "sites"> & {
  rules: Pick<PageReadDeps["rules"], "siteDecision">;
};

/**
 * Whether the agent may read this address at all: an http(s) page that is
 * neither SourceWeft's own, Chrome's store, nor on a block list (built in or
 * the person's own). The question about a new site is not part of it.
 */
async function siteReadable(url: string, deps: SiteRules): Promise<boolean> {
  const decision = deps.rules.siteDecision(url, {
    ...(await deps.sites()),
    allowedOrigins: [],
    skipAsking: true,
  });
  return decision !== "blocked" && decision !== "restricted";
}

/** One read the agent asked for, from consent to the message for the app.
 * Never retries and never switches to another way of reading. */
export async function runPageRead(
  request: PageReadRequest,
  deps: PageReadDeps,
): Promise<PageReadResultMessage> {
  const head = {
    type: "sourceweft:page-read-result" as const,
    version: 1 as const,
    id: request.id,
  };
  const fail = (
    status: Exclude<PageReadStatus, "ok">,
  ): PageReadResultMessage => ({ ...head, status });

  if (!PAGE_READ_SUPPORTED.includes(request.want)) return fail("unsupported");
  try {
    // A pin this panel never took (it was reopened) cannot be vouched for, so
    // nobody is asked anything for it.
    const pin = await deps.pin(request.pinId);
    if (!pin) return fail("page_changed");

    if (!consentAllows(await deps.consent(), "agent")) {
      if (!(await deps.askConsent())) return fail("declined");
    }
    if (!(await deps.allSites())) return fail("declined");

    // The pinned tab must still be there and on the same page; only a `#`
    // change keeps it the same. A pin taken before the address could be seen
    // (the first read after all-sites access is granted) holds while the tab
    // has not navigated since; the address seen first then stands for it.
    let pinned = pin.url;
    const check = async (): Promise<
      { url: string } | { error: "page_changed" | "unsupported" }
    > => {
      const tab = await deps.tab(pin.tabId);
      if (!tab) return { error: "page_changed" };
      // With all-sites access, only a restricted page hides its address.
      if (!tab.url) return { error: "unsupported" };
      if (pin.url === undefined) {
        if (
          pin.navigation === undefined ||
          (await deps.navigatedSince(pin.tabId, pin.navigation))
        ) {
          return { error: "page_changed" };
        }
        pinned ??= tab.url;
      }
      if (withoutHash(tab.url) !== withoutHash(pinned!)) {
        return { error: "page_changed" };
      }
      return { url: tab.url };
    };
    let tab = await check();
    if ("error" in tab) return fail(tab.error);

    // PDFs and videos are read another way, which this version lacks.
    if (deps.rules.captureSupport(tab.url) !== "ok") return fail("unsupported");
    // `restricted` is left for SourceWeft's own site here: other restricted
    // addresses were unsupported above. Neither is asked about.
    if (!(await siteReadable(tab.url, deps))) return fail("blocked");

    const { origin } = new URL(tab.url);
    if (!(await deps.siteApproved(origin)) && !(await deps.askSite(origin))) {
      return fail("declined");
    }
    // The questions may have stayed open while the tab moved on.
    tab = await check();
    if ("error" in tab) return fail(tab.error);

    const read = await deps.read(pin.tabId);
    // The script says where it ran: the tab may have moved after the check.
    if (withoutHash(read.url) !== withoutHash(pinned!)) {
      return fail("page_changed");
    }
    const built = deps.rules.buildPageCapture(read, request.id);
    if ("error" in built) return fail(built.error);
    if (built.kind !== "page" && built.kind !== "selection") {
      return fail("failed");
    }
    return {
      ...head,
      status: "ok",
      pages: [
        {
          kind: built.kind,
          url: built.url,
          title: built.title,
          text: built.text,
          truncated: built.truncated,
        },
      ],
    };
  } catch {
    return fail("failed");
  }
}

/** The longest title told to the web app, in UTF-16 code units. */
export const PAGE_TITLE_MAX_CHARS = 200;

/** One line, trimmed, at most 200 characters, a character never cut in two. */
export function pageTitleLine(title: string): string {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (line.length <= PAGE_TITLE_MAX_CHARS) return line;
  let cut = line.slice(0, PAGE_TITLE_MAX_CHARS);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

export type PageTitleDeps = SiteRules & {
  /** The stored consent version, whatever it holds. */
  consent: PageReadDeps["consent"];
  /** Whether the all-sites permission is held. Never asks for it. */
  hasAllSites: () => Promise<boolean>;
  /** The tab in front in the panel's window; null when there is none. */
  activeTab: () => Promise<{ url?: string; title?: string } | null>;
};

/**
 * The title of the tab in front, for the agent to know what "this" page is
 * (design 5.8); null unless the agent could read that tab: the current
 * consent, all-sites access, and an http(s) page no block list covers -- the
 * same checks as `runPageRead`, in its order. Nothing is asked and nothing is
 * injected: the title comes from the tab itself. Never the address.
 */
export async function currentPageTitle(
  deps: PageTitleDeps,
): Promise<string | null> {
  try {
    if (!consentAllows(await deps.consent(), "agent")) return null;
    if (!(await deps.hasAllSites())) return null;
    const tab = await deps.activeTab();
    // With all-sites access, only a restricted page hides its address.
    if (!tab?.url) return null;
    if (!(await siteReadable(tab.url, deps))) return null;
    return pageTitleLine(tab.title ?? "") || null;
  } catch {
    return null;
  }
}

/**
 * Tells the web app the title whenever it changes. A check that finishes
 * after a newer one has started is dropped, so a slow answer about the tab
 * left behind never overwrites the one in front.
 */
export function createPageTitleFeed(deps: {
  title: () => Promise<string | null>;
  post: (message: PageTitleMessage) => void;
}) {
  let latest = 0;
  let told: string | null | undefined;
  // A forced telling still owed, even when a newer check overtook it.
  let owed = false;
  return {
    /** `force` tells it again unchanged, for an app that just started
     * listening. */
    async refresh(options: { force?: boolean } = {}) {
      const run = ++latest;
      if (options.force) owed = true;
      const title = await deps.title().catch(() => null);
      if (run !== latest) return;
      if (!owed && title === told) return;
      owed = false;
      told = title;
      deps.post({ type: "sourceweft:page-title", version: 1, title });
    },
  };
}
