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
import {
  ARM_MS,
  createCooldown,
  createQueue,
  isDeliberate,
} from "../../lib/guards";
import {
  CONSENT_VERSION,
  captureHostMessage,
  consentAllows,
} from "../../lib/page-read";
import type { CaptureMessage } from "@sourceweft/contracts";
import { syncPanelBar } from "./overlays";
import { setUpPageRead } from "./page-read";

const CONSENT_KEY = "captureConsent";
const SITES_KEY = "captureSites";
const NOTICE_MS = 6_000;
const REFUSAL_MS = 30_000;
// Notices that stay: one offers a button, one is still pending.
const LASTING = new Set(["errorLinkOnly", "waitingForApp", "working"]);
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
  syncPanelBar();
  // The app can raise this question, so Agree is not live at once, and the
  // focus starts on the way out.
  const shownAt = performance.now();
  let pressedAt: number | undefined;
  agree.disabled = true;
  window.setTimeout(() => (agree.disabled = false), ARM_MS);
  agree.onpointerdown = () => (pressedAt = performance.now());
  decline.focus();
  return new Promise((resolve) => {
    agree.onclick = () => {
      const meant = isDeliberate({
        shownAt,
        now: performance.now(),
        pressedAt,
      });
      pressedAt = undefined;
      if (!meant) return;
      const result = onAgree();
      view.hidden = true;
      syncPanelBar();
      void result.then(resolve, () => resolve(false));
    };
    decline.onclick = () => {
      view.hidden = true;
      syncPanelBar();
      resolve(false);
    };
  });
}

async function approvedSites(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(SITES_KEY))[SITES_KEY];
  return Array.isArray(stored) ? (stored as string[]) : [];
}

export function setUpCapture(app: {
  post: (message: object) => void;
  /** SourceWeft's own web and API origins, never read for the agent. */
  ownOrigins?: readonly string[];
}) {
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
    if (key && !LASTING.has(key)) {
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

  const storedConsent = async () =>
    (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
  // The buttons work with the first consent or the current one.
  const hasConsent = async () => consentAllows(await storedConsent(), "manual");
  const refusals = createCooldown(REFUSAL_MS, Date.now);
  /** Asks unless the same question was just refused. */
  const unlessRefused = async (key: string, put: () => Promise<boolean>) => {
    if (refusals.blocked(key)) {
      say("refusedRecently");
      return false;
    }
    const agreed = await put();
    if (!agreed) refusals.refuse(key);
    return agreed;
  };
  // One question and one capture at a time, whoever asked.
  const queue = createQueue();
  // Always the current notice. Someone who agreed to the first one is told
  // that the sites they allowed stay allowed.
  const askConsent = async () => {
    const upgrading = (await storedConsent()) === 1;
    return ask(
      [
        "consentAgent",
        ...(upgrading ? ["consentKept"] : []),
        "consentWhere",
        "consentVisible",
      ].map(text),
      "consentAgree",
      async () => {
        await chrome.storage.local.set({ [CONSENT_KEY]: CONSENT_VERSION });
        return true;
      },
    );
  };
  const askSite = (origin: string) =>
    unlessRefused(origin, () =>
      ask(
        [
          chrome.i18n.getMessage("siteAsk", [
            // A plain-http site is shown as such: it is approved apart.
            origin.replace(/^https:\/\//, ""),
          ]),
        ],
        "permissionAllow",
        async () => {
          const sites = new Set([...(await approvedSites()), origin]);
          await chrome.storage.local.set({ [SITES_KEY]: [...sites] });
          return true;
        },
      ),
    );
  const siteApproved = async (origin: string) =>
    (await approvedSites()).includes(origin);

  const handle = async (request: CaptureRequest) => {
    saveLink.hidden = true;
    say("working");
    // A declined capture says nothing, except when nothing was even asked.
    let refusedAgain = false;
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
      siteApproved,
      askSite: (origin) => {
        refusedAgain = refusals.blocked(origin);
        return askSite(origin);
      },
      watch: (tabId) => {
        let moved = false;
        const updated = (
          id: number,
          change: { url?: string; status?: string },
        ) => {
          if (id === tabId && (change.url || change.status === "loading")) {
            moved = true;
          }
        };
        const activated = (info: { windowId: number }) => {
          if (info.windowId === windowId) moved = true;
        };
        chrome.tabs.onUpdated.addListener(updated);
        chrome.tabs.onActivated.addListener(activated);
        return {
          moved: () => moved,
          stop: () => {
            chrome.tabs.onUpdated.removeListener(updated);
            chrome.tabs.onActivated.removeListener(activated);
          },
        };
      },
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
    say(refusedAgain ? "refusedRecently" : ERRORS[result.error]);
    if (result.error === "link_only") {
      saveLink.hidden = false;
      saveLink.onclick = () =>
        void queue(() =>
          handle({
            ...request,
            action: "link",
            linkUrl: request.pageUrl,
            linkText: "",
            at: Date.now(),
          }),
        );
    }
  };

  // A button in the app grants no `activeTab`, so it needs the all-sites
  // permission. Kept up to date here so a click can request it at once.
  const refreshPermission = async () => {
    allSites = await chrome.permissions.contains(ALL_SITES);
    // The per-site answers go with the access, however it was withdrawn.
    if (!allSites) await chrome.storage.local.remove(SITES_KEY);
  };
  chrome.permissions.onAdded.addListener(() => void refreshPermission());
  chrome.permissions.onRemoved.addListener(() => void refreshPermission());
  void refreshPermission();

  const askForAllSites = async () => {
    if (allSites) return true;
    allSites = await unlessRefused("all-sites", async () => {
      const granted = await ask(
        [text("permissionWhy")],
        "permissionAllow",
        () => chrome.permissions.request(ALL_SITES),
      );
      if (!granted) say("permissionDeclined");
      return granted;
    });
    return allSites;
  };

  // Further requests from the app are dropped while one is open.
  let busy = false;
  const fromApp = async (action: CaptureAction) => {
    if (busy) return;
    busy = true;
    try {
      await queue(async () => {
        if (
          !(await hasConsent()) &&
          !(await unlessRefused("consent", askConsent))
        ) {
          return;
        }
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
      });
    } finally {
      busy = false;
    }
  };

  saveLink.textContent = text("menuSaveLink");

  // The agent's reads: they need the current consent, and go through the same
  // questions, cooldowns and queue as the buttons.
  const pageRead = setUpPageRead({
    post: app.post,
    queue,
    windowId: () => windowId,
    ownOrigins: app.ownOrigins ?? [],
    consent: storedConsent,
    askConsent: () => unlessRefused("consent", askConsent),
    allSites: askForAllSites,
    siteApproved,
    askSite,
    hasAllSites: () => chrome.permissions.contains(ALL_SITES),
    consentKey: CONSENT_KEY,
    postTitle: (message) => {
      if (listening) app.post(message);
    },
  });

  /** A menu click recorded for this window, taken once. */
  const takeStashed = () =>
    queue(async () => {
      const key = `capture:${windowId}`;
      const request = (await chrome.storage.session.get(key))[key] as
        CaptureRequest | undefined;
      if (!request) return;
      await chrome.storage.session.remove(key);
      await handle(request);
    });

  void chrome.windows.getCurrent().then((current) => {
    windowId = current.id;
    pageRead.refreshTitle();
    chrome.storage.session.onChanged.addListener((changes) => {
      if (changes[`capture:${windowId}`]?.newValue) void takeStashed();
    });
    void takeStashed();
  });

  return {
    onWebEvent(event: Exclude<WebEvent, { type: "connect-browser" }>) {
      if (event.type === "page-pin") {
        pageRead.pin(event.pinId);
      } else if (event.type === "page-read") {
        pageRead.read(event);
      } else if (event.type === "request") {
        void fromApp(event.action);
      } else if (event.type === "listening") {
        listening = event.listening;
        if (listening) {
          app.post(captureHostMessage());
          pageRead.refreshTitle({ force: true });
        }
        for (const id of [...waiting.keys()]) apply(id, event);
      } else {
        apply(event.id, event);
      }
    },
  };
}
