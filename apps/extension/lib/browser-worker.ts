import { BLOCKED_SITES } from "./blocked-sites";
import {
  CREDENTIAL_KEY,
  ENABLED_KEY,
  STATUS_KEY,
  allowSite,
  allowSiteOnce,
  clearCredential,
  createStartedCalls,
  dropAllOnceSites,
  dropOnceSites,
  isEnabled,
  readCredential,
  readOnceSites,
  readSiteLists,
  setEnabled,
} from "./control-state";
import {
  type GatewaySocket,
  connectGateway,
  keepGateway,
} from "./gateway-client";
import {
  type SiteAccessDeps,
  createSitePrompts,
  handlePromptMessage,
} from "./site-policy";
import { targets } from "./targets";

export const ALL_SITES = { origins: ["<all_urls>"] };
const ALARM = "browserGateway";

/** On means switched on and still holding the all-sites permission. */
export const isBrowserControlOn = async () =>
  (await isEnabled(chrome.storage.local)) &&
  (await chrome.permissions.contains(ALL_SITES));

/** Wires the site question to its window. What it returns is what
 * `checkSiteAccess` needs. */
function setUpSiteAccess(ownOrigins: string[]): SiteAccessDeps {
  const pageUrl = chrome.runtime.getURL("/permission.html");
  const prompts = createSitePrompts({
    openWindow: async (requestId) => {
      const opened = await chrome.windows.create({
        url: `${pageUrl}?request=${requestId}`,
        type: "popup",
        width: 480,
        height: 600,
        focused: true,
      });
      if (opened?.id === undefined) throw new Error("No window");
      return opened.id;
    },
    closeWindow: (windowId) => chrome.windows.remove(windowId),
    randomId: () => crypto.randomUUID(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  chrome.windows.onRemoved.addListener(prompts.windowClosed);
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const reply = handlePromptMessage(prompts, message, sender, {
      extensionId: chrome.runtime.id,
      pageUrl,
    });
    if (reply) sendResponse(reply);
  });
  const { local, session } = chrome.storage;
  return {
    prompts,
    ownOrigins,
    builtInBlocked: Object.values(BLOCKED_SITES).flat(),
    readSites: () => readSiteLists(local),
    readOnceSites: (threadId) => readOnceSites(session, threadId),
    allowSiteOnce: (threadId, origin) =>
      allowSiteOnce(session, threadId, origin),
    allowSite: (origin) => allowSite(local, origin),
  };
}

/** The service worker's side of browser control: holds the gateway. Call once,
 * synchronously, so that its events can wake a stopped worker. */
export function setUpBrowserControl() {
  const { webOrigin, apiOrigin } = targets(
    (import.meta as unknown as { env: Record<string, string | undefined> }).env,
  );
  const url = new URL("/v1/browser-devices/socket", apiOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const local = chrome.storage.local;
  const session = chrome.storage.session;
  const markStarted = createStartedCalls(session);
  setUpSiteAccess([webOrigin, apiOrigin]);

  const sync = keepGateway({
    wanted: async () =>
      (await isBrowserControlOn())
        ? ((await readCredential(local))?.token ?? null)
        : null,
    open: () =>
      connectGateway(
        {
          url: url.href,
          isEnabled: isBrowserControlOn,
          readCredential: () => readCredential(local),
          clearCredential: (token) => clearCredential(local, token),
          markStarted,
          createSocket: (address) =>
            new WebSocket(address) as unknown as GatewaySocket,
          onStatus: (status) => {
            void session.set({ [STATUS_KEY]: status });
            // A fresh socket cannot be trusted to deliver the `run_end` that
            // would have cleared "once" grants, so clear them all on connect.
            if (status === "connected") void dropAllOnceSites(session);
          },
          setTimeout: (run, ms) => setTimeout(run, ms),
          clearTimeout: (timer) =>
            clearTimeout(timer as ReturnType<typeof setTimeout>),
          random: Math.random,
        },
        // No page action exists yet, so none is allowed.
        async () => ({ ok: false, errorCode: "NOT_ALLOWED" }),
        // "Allow once" lasts until the run ends.
        (threadId) => void dropOnceSites(chrome.storage.session, threadId),
      ),
    // A stopped worker loses its reconnect timer; the alarm wakes it again.
    keepAwake: async (on) => {
      if (!on) await chrome.alarms.clear(ALARM);
      else if (!(await chrome.alarms.get(ALARM)))
        await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    },
  });
  const check = () => void sync();

  local.onChanged.addListener((changes) => {
    // Turning control off or disconnecting also fails closed on "once" grants.
    const disabled =
      changes[ENABLED_KEY] && changes[ENABLED_KEY].newValue !== true;
    const disconnected =
      changes[CREDENTIAL_KEY] && changes[CREDENTIAL_KEY].newValue === undefined;
    if (disabled || disconnected) void dropAllOnceSites(session);
    if (changes[ENABLED_KEY] || changes[CREDENTIAL_KEY]) check();
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) check();
  });
  chrome.runtime.onStartup.addListener(check);
  chrome.permissions.onAdded.addListener(check);
  // Access taken back in Chrome's settings turns browser control off.
  chrome.permissions.onRemoved.addListener(() => {
    void chrome.permissions.contains(ALL_SITES).then(async (granted) => {
      if (!granted) await setEnabled(local, false);
      check();
    });
  });
  check();
}
