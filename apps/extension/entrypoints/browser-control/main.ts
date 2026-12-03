import { ALL_SITES, isBrowserControlOn } from "../../lib/browser-worker";
import {
  CREDENTIAL_KEY,
  STATUS_KEY,
  clearCredential,
  readCredential,
  saveCredential,
  setEnabled,
} from "../../lib/control-state";
import { browserName, pair } from "../../lib/pairing";
import { targets } from "../../lib/targets";

const { appUrl, webOrigin, apiOrigin } = targets(
  (import.meta as unknown as { env: Record<string, string | undefined> }).env,
);
const local = chrome.storage.local;
const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const toggle = byId<HTMLButtonElement>("switch");
const connect = byId<HTMLButtonElement>("connect");
const disconnect = byId<HTMLButtonElement>("disconnect");
let on = false;
let pairing = false;

const say = (key: string | null) => {
  byId("error").textContent = key ? text(key) : "";
};

async function render() {
  on = await isBrowserControlOn();
  const paired = (await readCredential(local)) !== null;
  const status = (await chrome.storage.session.get(STATUS_KEY))[STATUS_KEY];
  byId("switch-status").textContent = text(on ? "controlOn" : "controlOff");
  toggle.textContent = text(on ? "controlTurnOff" : "controlTurnOn");
  byId("connection-status").textContent = text(
    pairing
      ? "controlConnecting"
      : !paired
        ? status === "revoked"
          ? "controlRevoked"
          : "controlNotPaired"
        : !on
          ? "controlPaused"
          : status === "connected"
            ? "controlConnected"
            : "controlConnecting",
  );
  connect.hidden = !on || paired;
  connect.disabled = pairing;
  disconnect.hidden = !paired;
}

toggle.addEventListener("click", () => {
  say(null);
  if (on) {
    void setEnabled(local, false);
    return;
  }
  // Asked first thing in the click, where Chrome still accepts the request.
  void chrome.permissions.request(ALL_SITES).then(async (granted) => {
    if (!granted) say("controlDeclined");
    await setEnabled(local, granted);
    await render();
  });
});

connect.addEventListener("click", () => {
  say(null);
  pairing = true;
  void render();
  void pair({
    webOrigin,
    apiOrigin,
    redirectUrl: chrome.identity.getRedirectURL("browser-pair"),
    browserName: browserName(
      (navigator as Navigator & { userAgentData?: object }).userAgentData,
    ),
    launchWebAuthFlow: (url) =>
      chrome.identity.launchWebAuthFlow({ url, interactive: true }),
    fetch: (url, init) => fetch(url, init),
    saveCredential: (credential) => saveCredential(local, credential),
  })
    // The reason stays unlogged: it could quote the flow's address.
    .catch(() => say("controlPairFailed"))
    .finally(() => {
      pairing = false;
      void render();
    });
});

disconnect.addEventListener("click", () => {
  say(null);
  void clearCredential(local);
});

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = text("controlTitle");
byId("title").textContent = text("controlTitle");
byId("explain").replaceChildren(
  ...["controlWhat", "controlAsk", "controlWhere", "controlDebugger"].map(
    (key) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = text(key);
      return paragraph;
    },
  ),
);
byId("connection-title").textContent = text("controlConnectionTitle");
byId("disconnect-note").textContent = text("controlDisconnectNote");
connect.textContent = text("controlConnect");
disconnect.textContent = text("controlDisconnect");
const openApp = byId<HTMLAnchorElement>("open-app");
openApp.textContent = text("controlOpenApp");
openApp.href = appUrl;

const refresh = () => void render();
local.onChanged.addListener(refresh);
chrome.storage.session.onChanged.addListener(refresh);
chrome.permissions.onAdded.addListener(refresh);
chrome.permissions.onRemoved.addListener(refresh);
refresh();
