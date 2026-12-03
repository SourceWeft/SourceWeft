import {
  ALL_SITES,
  CONTROL_RESUME_MESSAGE,
  CONTROL_STOP_MESSAGE,
  isBrowserControlOn,
} from "../../lib/browser-worker";
import {
  STATUS_KEY,
  blockSite,
  clearCredential,
  readControlledTabs,
  readCredential,
  readSiteLists,
  readStoppedThreads,
  reconcilePairedUser,
  removeAllowedSite,
  saveCredential,
  setEnabled,
  unblockSite,
} from "../../lib/control-state";
import { browserName, pair } from "../../lib/pairing";
import { blockedHostFrom } from "../../lib/site-policy";
import { targets } from "../../lib/targets";

const { appUrl, webOrigin, apiOrigin } = targets(
  (import.meta as unknown as { env: Record<string, string | undefined> }).env,
);
const local = chrome.storage.local;
const session = chrome.storage.session;
const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const originOf = (address: string) => {
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
};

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
  const sites = await readSiteLists(local);
  list("allowed", sites.allowed, (origin) => removeAllowedSite(local, origin));
  list("blocked", sites.blocked, (host) => unblockSite(local, host));
  await renderActivity();
}

/** Tells the worker to stop or resume a conversation; only this page and the
 * in-page marker are trusted to ask. */
const signal = (type: string, threadId: string) =>
  void chrome.runtime.sendMessage({ type, threadId });

function activityItem(
  origins: string[],
  buttonLabel: string,
  onClick: () => void,
) {
  const item = document.createElement("li");
  const names = document.createElement("span");
  names.dir = "ltr";
  names.textContent = origins.length
    ? origins.join(", ")
    : text("controlConversation");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = buttonLabel;
  button.addEventListener("click", onClick);
  item.append(names, button);
  return item;
}

/** The conversations driving this browser, and the ones the user has stopped. */
async function renderActivity() {
  const records = await readControlledTabs(session);
  const stopped = await readStoppedThreads(local);
  const byThread = new Map<string, string[]>();
  for (const record of records) {
    if (record.threadId === null) continue;
    const tab = await chrome.tabs.get(record.tabId).catch(() => undefined);
    if (!tab) continue;
    const origins = byThread.get(record.threadId) ?? [];
    origins.push(originOf(tab.url ?? ""));
    byThread.set(record.threadId, origins);
  }
  const active = [...byThread].filter(
    ([threadId]) => !stopped.includes(threadId),
  );
  byId("activity-empty").hidden = active.length > 0;
  byId("activity").replaceChildren(
    ...active.map(([threadId, origins]) =>
      activityItem(origins, text("controlStop"), () =>
        signal(CONTROL_STOP_MESSAGE, threadId),
      ),
    ),
  );
  byId("stopped-empty").hidden = stopped.length > 0;
  byId("stopped").replaceChildren(
    ...stopped.map((threadId) =>
      activityItem(byThread.get(threadId) ?? [], text("controlResume"), () =>
        signal(CONTROL_RESUME_MESSAGE, threadId),
      ),
    ),
  );
}

/** One of the user's site lists, each entry with its remove button. */
function list(
  id: string,
  entries: string[],
  remove: (entry: string) => Promise<void>,
) {
  byId(`${id}-empty`).hidden = entries.length > 0;
  byId(id).replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.dir = "ltr";
      name.textContent = entry;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text("controlRemove");
      button.setAttribute("aria-label", `${text("controlRemove")} ${entry}`);
      button.addEventListener("click", () => void remove(entry));
      item.append(name, button);
      return item;
    }),
  );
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
    saveCredential: async (credential) => {
      // Switching accounts drops the previous account's always-allow list.
      await reconcilePairedUser(local, credential.userId);
      await saveCredential(local, credential);
    },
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

const address = byId<HTMLInputElement>("block-address");
byId<HTMLFormElement>("block").addEventListener("submit", (event) => {
  event.preventDefault();
  const host = blockedHostFrom(address.value);
  byId("block-error").textContent = host ? "" : text("controlBlockInvalid");
  if (!host) return;
  void blockSite(local, host).then(() => (address.value = ""));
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
byId("activity-title").textContent = text("controlActivityTitle");
byId("activity-empty").textContent = text("controlActivityEmpty");
byId("stopped-title").textContent = text("controlStoppedTitle");
byId("stopped-empty").textContent = text("controlStoppedEmpty");
byId("allowed-title").textContent = text("controlAllowedTitle");
byId("allowed-empty").textContent = text("controlAllowedEmpty");
byId("blocked-title").textContent = text("controlBlockedTitle");
byId("blocked-note").textContent = text("controlBlockedNote");
byId("blocked-empty").textContent = text("controlBlockedEmpty");
byId("block-label").textContent = text("controlBlockLabel");
byId("block-submit").textContent = text("controlBlock");
const openApp = byId<HTMLAnchorElement>("open-app");
openApp.textContent = text("controlOpenApp");
openApp.href = appUrl;

const refresh = () => void render();
local.onChanged.addListener(refresh);
chrome.storage.session.onChanged.addListener(refresh);
chrome.permissions.onAdded.addListener(refresh);
chrome.permissions.onRemoved.addListener(refresh);
refresh();
