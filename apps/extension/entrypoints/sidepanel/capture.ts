import { runCapture, type CaptureError } from "../../lib/capture-flow";
import {
  buildLinkCapture,
  buildPageCapture,
  buildScreenshotCapture,
} from "../../lib/capture-message";
import {
  captureSupport,
  isFresh,
  type CaptureAction,
  type CaptureRequest,
} from "../../lib/capture-request";
import {
  nextDelivery,
  type Delivery,
  type DeliveryEvent,
  type WebEvent,
} from "../../lib/delivery";
import type { CaptureMessage } from "@sourceweft/contracts";

const CONSENT_KEY = "captureConsent";
const SITES_KEY = "captureSites";
const NOTICE_MS = 4_000;
const ALL_SITES = { origins: ["<all_urls>"] };
const RECEIPT_TIMEOUT_MS = 15_000;

const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const REJECTIONS: Record<string, string> = {
  limit: "rejectedLimit",
  images_full: "rejectedImages",
  no_composer: "rejectedNoComposer",
};
const ERRORS: Record<CaptureError, string | null> = {
  stale: null,
  declined: null,
  no_access: "errorNoAccess",
  page_changed: "errorPageChanged",
  unsupported: "errorUnsupported",
  link_only: "errorLinkOnly",
  no_text: "errorNoText",
  too_large: "errorTooLarge",
  failed: "errorFailed",
};

/** Shows a consent or permission question; resolves with the answer. */
function ask(
  messages: string[],
  agreeKey: string,
  // Runs inside the click, where Chrome still accepts a permission request.
  onAgree: () => Promise<boolean>,
): Promise<boolean> {
  const view = byId("ask");
  byId("ask-text").replaceChildren(
    ...messages.map((message) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = message;
      return paragraph;
    }),
  );
  const agree = byId<HTMLButtonElement>("ask-agree");
  const decline = byId<HTMLButtonElement>("ask-decline");
  agree.textContent = text(agreeKey);
  decline.textContent = text("decline");
  view.hidden = false;
  return new Promise((resolve) => {
    agree.onclick = () => {
      const result = onAgree();
      view.hidden = true;
      void result.then(resolve, () => resolve(false));
    };
    decline.onclick = () => {
      view.hidden = true;
      resolve(false);
    };
  });
}

async function approvedSites(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(SITES_KEY))[SITES_KEY];
  return Array.isArray(stored) ? (stored as string[]) : [];
}

export function setUpCapture(app: { post: (message: object) => void }) {
  const bar = byId("capture-bar");
  const status = byId("capture-status");
  const saveLink = byId<HTMLButtonElement>("save-link");
  let windowId: number | undefined;
  let listening = false;
  let allSites = false;
  const waiting = new Map<
    string,
    { delivery: Delivery; message: CaptureMessage; timer?: number }
  >();

  let notice: number | undefined;
  // Nothing is shown unless there is something to say.
  const say = (key: string | null) => {
    window.clearTimeout(notice);
    status.textContent = key ? text(key) : "";
    bar.hidden = !key;
    if (key === "delivered") {
      notice = window.setTimeout(() => say(null), NOTICE_MS);
    }
  };

  const apply = (id: string, event: DeliveryEvent) => {
    const entry = waiting.get(id);
    if (!entry) return;
    const delivery = nextDelivery(entry.delivery, event);
    if (delivery === entry.delivery) return;
    entry.delivery = delivery;
    if (delivery.status === "sent") {
      app.post(entry.message);
      entry.timer = window.setTimeout(
        () => apply(id, { type: "timeout" }),
        RECEIPT_TIMEOUT_MS,
      );
      return;
    }
    window.clearTimeout(entry.timer);
    waiting.delete(id);
    if (delivery.status === "done") say("delivered");
    else if (delivery.status === "timeout") say("errorNotDelivered");
    else say(REJECTIONS[delivery.reason ?? ""] ?? "errorNotDelivered");
  };

  const deliver = (message: CaptureMessage) => {
    waiting.set(message.id, {
      delivery: { status: "pending", id: message.id },
      message,
    });
    if (listening) apply(message.id, { type: "listening", listening: true });
    else say("waitingForApp");
  };

  const hasConsent = async () =>
    (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY] === 1;
  const askConsent = () =>
    ask(
      ["consentWhat", "consentWhere", "consentVisible"].map(text),
      "consentAgree",
      async () => {
        await chrome.storage.local.set({ [CONSENT_KEY]: 1 });
        return true;
      },
    );

  const handle = async (request: CaptureRequest) => {
    saveLink.hidden = true;
    say("working");
    const result = await runCapture(request, {
      rules: {
        isFresh,
        captureSupport,
        buildPageCapture,
        buildScreenshotCapture,
        buildLinkCapture,
      },
      now: Date.now,
      newId: () => crypto.randomUUID(),
      hasConsent,
      askConsent,
      siteApproved: async (origin) => (await approvedSites()).includes(origin),
      askSite: (origin) =>
        ask(
          [chrome.i18n.getMessage("siteAsk", [new URL(origin).host])],
          "permissionAllow",
          async () => {
            const sites = new Set([...(await approvedSites()), origin]);
            await chrome.storage.local.set({ [SITES_KEY]: [...sites] });
            return true;
          },
        ),
      tab: async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        return { url: tab.url, title: tab.title, active: tab.active };
      },
      read: async (tabId) => {
        const [injected] = await chrome.scripting.executeScript({
          target: { tabId },
          files: ["/extract.js"],
        });
        return injected!.result as Awaited<
          ReturnType<Parameters<typeof runCapture>[1]["read"]>
        >;
      },
      screenshot: (id, format) =>
        chrome.tabs.captureVisibleTab(id, {
          format,
          ...(format === "jpeg" ? { quality: 85 } : {}),
        }),
    });
    if ("message" in result) {
      deliver(result.message);
      return;
    }
    say(ERRORS[result.error]);
    if (result.error === "link_only") {
      saveLink.hidden = false;
      saveLink.onclick = () =>
        void handle({
          ...request,
          action: "link",
          linkUrl: request.pageUrl,
          linkText: "",
          at: Date.now(),
        });
    }
  };

  // A button in the app grants no `activeTab`, so it needs the all-sites
  // permission. Kept up to date here so a click can request it at once.
  const refreshPermission = async () => {
    allSites = await chrome.permissions.contains(ALL_SITES);
  };
  chrome.permissions.onAdded.addListener(() => void refreshPermission());
  chrome.permissions.onRemoved.addListener(() => {
    // Withdrawing the access withdraws the per-site answers with it.
    void chrome.storage.local.remove(SITES_KEY);
    void refreshPermission();
  });
  void refreshPermission();

  const askForAllSites = async () => {
    if (allSites) return true;
    allSites = await ask([text("permissionWhy")], "permissionAllow", () =>
      chrome.permissions.request(ALL_SITES),
    );
    if (!allSites) say("permissionDeclined");
    return allSites;
  };

  // One request at a time: the app cannot stack questions or captures.
  let busy = false;
  const fromApp = async (action: CaptureAction) => {
    if (busy) return;
    busy = true;
    try {
      if (!(await hasConsent()) && !(await askConsent())) return;
      if (!(await askForAllSites())) return;
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      if (!tab?.id || windowId === undefined) return;
      await handle({
        action,
        tabId: tab.id,
        windowId,
        pageUrl: tab.url ?? "",
        fromApp: true,
        at: Date.now(),
      });
    } finally {
      busy = false;
    }
  };

  saveLink.textContent = text("menuSaveLink");

  /** A menu click recorded for this window, taken once. */
  const takeStashed = async () => {
    const key = `capture:${windowId}`;
    const request = (await chrome.storage.session.get(key))[key] as
      CaptureRequest | undefined;
    if (!request) return;
    await chrome.storage.session.remove(key);
    await handle(request);
  };

  void chrome.windows.getCurrent().then((current) => {
    windowId = current.id;
    chrome.storage.session.onChanged.addListener((changes) => {
      if (changes[`capture:${windowId}`]?.newValue) void takeStashed();
    });
    void takeStashed();
  });

  return {
    onWebEvent(event: WebEvent) {
      if (event.type === "request") {
        void fromApp(event.action);
      } else if (event.type === "listening") {
        listening = event.listening;
        if (listening)
          app.post({ type: "sourceweft:capture-host", version: 1 });
        for (const id of [...waiting.keys()]) apply(id, event);
      } else {
        apply(event.id, event);
      }
    },
  };
}
