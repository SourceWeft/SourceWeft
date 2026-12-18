import type {
  CaptureHostMessage,
  CurrentPageWant,
  PageReadKind,
  PageReadResultMessage,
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
 * extension could not see the address then. */
export type Pin = { tabId: number; url?: string };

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
  /** Runs the extraction script in the tab; it need not be in front. */
  read: (tabId: number) => Promise<{
    url: string;
    title: string;
    selection: string;
    articleText: string;
  }>;
};

const withoutHash = (url: string) => url.split("#")[0];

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
    // change keeps it the same.
    const check = async (): Promise<
      { url: string } | { error: "page_changed" | "unsupported" }
    > => {
      const tab = await deps.tab(pin.tabId);
      if (!tab) return { error: "page_changed" };
      // With all-sites access, only a restricted page hides its address.
      if (!tab.url) return { error: "unsupported" };
      if (!pin.url || withoutHash(tab.url) !== withoutHash(pin.url)) {
        return { error: "page_changed" };
      }
      return { url: tab.url };
    };
    let tab = await check();
    if ("error" in tab) return fail(tab.error);

    // PDFs and videos are read another way, which this version lacks.
    if (deps.rules.captureSupport(tab.url) !== "ok") return fail("unsupported");
    const decision = deps.rules.siteDecision(tab.url, {
      ...(await deps.sites()),
      allowedOrigins: [],
      skipAsking: true,
    });
    // `restricted` is left for SourceWeft's own site here: other restricted
    // addresses were unsupported above. Neither is asked about.
    if (decision === "blocked" || decision === "restricted") {
      return fail("blocked");
    }

    const { origin } = new URL(tab.url);
    if (!(await deps.siteApproved(origin)) && !(await deps.askSite(origin))) {
      return fail("declined");
    }
    // The questions may have stayed open while the tab moved on.
    tab = await check();
    if ("error" in tab) return fail(tab.error);

    const read = await deps.read(pin.tabId);
    // The script says where it ran: the tab may have moved after the check.
    if (withoutHash(read.url) !== withoutHash(pin.url!)) {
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
