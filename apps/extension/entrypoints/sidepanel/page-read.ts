import { BLOCKED_SITES } from "../../lib/blocked-sites";
import { buildPageCapture } from "../../lib/capture-message";
import { captureSupport } from "../../lib/capture-request";
import { readSiteLists } from "../../lib/control-state";
import {
  createPins,
  runPageRead,
  type Pin,
  type PageReadDeps,
} from "../../lib/page-read";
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
    read: async (tabId) => {
      const [injected] = await chrome.scripting.executeScript({
        target: { tabId },
        files: ["/extract.js"],
      });
      return injected!.result as Awaited<ReturnType<PageReadDeps["read"]>>;
    },
  };

  return {
    pin(pinId: string) {
      const windowId = panel.windowId();
      pins.add(
        pinId,
        chrome.tabs
          .query(
            windowId === undefined
              ? { active: true, currentWindow: true }
              : { active: true, windowId },
          )
          .then(([tab]) =>
            tab?.id === undefined ? undefined : { tabId: tab.id, url: tab.url },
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
