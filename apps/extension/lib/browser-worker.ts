import {
  CREDENTIAL_KEY,
  ENABLED_KEY,
  STATUS_KEY,
  clearCredential,
  createStartedCalls,
  isEnabled,
  readCredential,
  setEnabled,
} from "./control-state";
import {
  type GatewaySocket,
  connectGateway,
  keepGateway,
} from "./gateway-client";
import { targets } from "./targets";

export const ALL_SITES = { origins: ["<all_urls>"] };
const ALARM = "browserGateway";

/** On means switched on and still holding the all-sites permission. */
export const isBrowserControlOn = async () =>
  (await isEnabled(chrome.storage.local)) &&
  (await chrome.permissions.contains(ALL_SITES));

/** The service worker's side of browser control: holds the gateway. Call once,
 * synchronously, so that its events can wake a stopped worker. */
export function setUpBrowserControl() {
  const { apiOrigin } = targets(
    (import.meta as unknown as { env: Record<string, string | undefined> }).env,
  );
  const url = new URL("/v1/browser-devices/socket", apiOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const local = chrome.storage.local;
  const markStarted = createStartedCalls(chrome.storage.session);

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
          onStatus: (status) =>
            void chrome.storage.session.set({ [STATUS_KEY]: status }),
          setTimeout: (run, ms) => setTimeout(run, ms),
          clearTimeout: (timer) =>
            clearTimeout(timer as ReturnType<typeof setTimeout>),
          now: Date.now,
          random: Math.random,
        },
        // No page action exists yet, so none is allowed.
        async () => ({ ok: false, errorCode: "NOT_ALLOWED" }),
        () => {},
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
