import { BLOCKED_SITES } from "../../lib/blocked-sites";
import { buildPageCapture } from "../../lib/capture-message";
import { captureSupport } from "../../lib/capture-request";
import { BLOCKED_KEY, readSiteLists } from "../../lib/control-state";
import {
  createNavigationLog,
  createPageTitleFeed,
  createPins,
  currentPageTitle,
  runPageRead,
  type Pin,
  type PageReadDeps,
} from "../../lib/page-read";
import type { PageTitleMessage } from "@sourceweft/contracts";
import { siteDecision } from "../../lib/site-policy";

type PageReadPanel = {
  post: (message: object) => void;
  /** One question and one read at a time, shared with the capture buttons. */
  queue: <T>(job: () => Promise<T>) => Promise<T>;
  windowId: () => number | undefined;
  /** SourceWeft's own web and API origins: never read for the agent. */
  ownOrigins: readonly string[];
  consent: () => Promise<unknown>;
  /** Each goes through the panel's question, with its arming delay and the
   * cooldown after a refusal. */
  askConsent: () => Promise<boolean>;
  allSites: () => Promise<boolean>;
  siteApproved: (origin: string) => Promise<boolean>;
  askSite: (origin: string) => Promise<boolean>;
  /** Whether all-sites access is held, without asking. */
  hasAllSites: () => Promise<boolean>;
  /** Where the consent is stored in `storage.local`. */
  consentKey: string;
  /** Sends the page title to the app; the panel drops it while the app is
   * not listening. */
  postTitle: (message: PageTitleMessage) => void;
};

const BUILT_IN_BLOCKED = Object.values(BLOCKED_SITES).flat();

/**
 * The side panel's end of reading the page a question was asked about (#793):
 * pins the tab in front when the app says send was pressed, and reads it when
 * the agent asks. Every read answers exactly once.
 */
export function setUpPageRead(panel: PageReadPanel) {
  // A pin is taken the moment its message arrives; a read right behind it
  // waits for the same lookup.
  const pins = createPins<Promise<Pin | undefined>>();
  // Loads seen in any tab, so a pin taken before its address could be seen
  // still holds while its tab stays put. Needs no host permission.
  const navigations = createNavigationLog();
  chrome.tabs.onUpdated.addListener((tabId, change) =>
    navigations.seen(tabId, change),
  );
  chrome.tabs.onRemoved.addListener((tabId) => navigations.forget(tabId));

  const deps: PageReadDeps = {
    rules: { captureSupport, buildPageCapture, siteDecision },
    pin: (pinId) => pins.get(pinId) ?? Promise.resolve(undefined),
    consent: panel.consent,
    askConsent: panel.askConsent,
    allSites: panel.allSites,
    tab: async (tabId) => {
      try {
        const tab = await chrome.tabs.get(tabId);
        return { url: tab.url, title: tab.title };
      } catch {
        return null;
      }
    },
    sites: async () => ({
      ownOrigins: panel.ownOrigins,
      blockedHosts: [
        ...BUILT_IN_BLOCKED,
        ...(await readSiteLists(chrome.storage.local)).blocked,
      ],
    }),
    siteApproved: panel.siteApproved,
    askSite: panel.askSite,
    navigatedSince: navigations.since,
    read: async (tabId) => {
      const [injected] = await chrome.scripting.executeScript({
        target: { tabId },
        files: ["/extract.js"],
      });
      return injected!.result as Awaited<ReturnType<PageReadDeps["read"]>>;
    },
  };

  // The title of the tab in front (design 5.8), told on every change that
  // could change it or whether it may be told.
  const titles = createPageTitleFeed({
    title: () =>
      currentPageTitle({
        rules: deps.rules,
        sites: deps.sites,
        consent: panel.consent,
        hasAllSites: panel.hasAllSites,
        activeTab: async () => {
          const windowId = panel.windowId();
          if (windowId === undefined) return null;
          const [tab] = await chrome.tabs.query({ active: true, windowId });
          return tab ? { url: tab.url, title: tab.title } : null;
        },
      }),
    post: panel.postTitle,
  });
  const refreshTitle = () => void titles.refresh();
  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId === panel.windowId()) refreshTitle();
  });
  chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (!tab.active || tab.windowId !== panel.windowId()) return;
    if (change.title !== undefined || change.url !== undefined) refreshTitle();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (panel.consentKey in changes || BLOCKED_KEY in changes) refreshTitle();
  });
  chrome.permissions.onAdded.addListener(refreshTitle);
  chrome.permissions.onRemoved.addListener(refreshTitle);

  return {
    /** Tells the app the title now; `force` even when unchanged. */
    refreshTitle(options: { force?: boolean } = {}) {
      void titles.refresh(options);
    },
    pin(pinId: string) {
      const windowId = panel.windowId();
      // Before the lookup, so a load starting meanwhile is not missed.
      const navigation = navigations.mark();
      pins.add(
        pinId,
        chrome.tabs
          .query(
            windowId === undefined
              ? { active: true, currentWindow: true }
              : { active: true, windowId },
          )
          .then(([tab]) =>
            tab?.id === undefined
              ? undefined
              : {
                  tabId: tab.id,
                  url: tab.url,
                  navigation,
                },
          )
          .catch(() => undefined),
      );
    },
    read(request: Parameters<typeof runPageRead>[0]) {
      void panel
        .queue(() => runPageRead(request, deps))
        .then((result) => {
          // Status, kind and size only: never an address or any text.
          console.info("page read", {
            status: result.status,
            want: request.want,
            chars:
              result.status === "ok"
                ? result.pages.reduce((sum, page) => sum + page.text.length, 0)
                : 0,
          });
          panel.post(result);
        });
    },
  };
}
