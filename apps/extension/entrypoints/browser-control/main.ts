import { ALL_SITES } from "../../lib/browser-worker";
import { connectThisBrowser } from "../../lib/connect";
import {
  STATUS_KEY,
  blockSite,
  clearCredential,
  readCredential,
  readSiteLists,
  removeAllowedSite,
  unblockSite,
} from "../../lib/control-state";
import { bindModeControl } from "../../lib/mode-control";
import { blockedHostFrom } from "../../lib/site-policy";
import { targets } from "../../lib/targets";

const { appUrl } = targets(
  (import.meta as unknown as { env: Record<string, string | undefined> }).env,
);
const local = chrome.storage.local;
const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const connect = byId<HTMLButtonElement>("connect");
const restore = byId<HTMLButtonElement>("restore");
const disconnect = byId<HTMLButtonElement>("disconnect");
let pairing = false;

const mode = bindModeControl(
  {
    askRadio: byId<HTMLInputElement>("mode-ask"),
    skipRadio: byId<HTMLInputElement>("mode-skip"),
    confirm: byId<HTMLElement>("mode-confirm"),
    confirmButton: byId<HTMLButtonElement>("mode-skip-confirm"),
    cancelButton: byId<HTMLButtonElement>("mode-skip-cancel"),
  },
  { local },
);

const say = (key: string | null) => {
  byId("error").textContent = key ? text(key) : "";
};

async function render() {
  const paired = (await readCredential(local)) !== null;
  const hasAccess = await chrome.permissions.contains(ALL_SITES);
  const status = (await chrome.storage.session.get(STATUS_KEY))[STATUS_KEY];
  byId("connection-status").textContent = text(
    pairing
      ? "controlConnecting"
      : !paired
        ? status === "revoked"
          ? "controlRevoked"
          : "controlNotPaired"
        : !hasAccess
          ? "accessMissing"
          : status === "connected"
            ? "controlConnected"
            : "controlConnecting",
  );
  // Connect while unpaired; otherwise either restore access (if the user took
  // it back in Chrome) or disconnect.
  connect.hidden = paired;
  connect.disabled = pairing;
  restore.hidden = !paired || hasAccess;
  disconnect.hidden = !paired;
  const sites = await readSiteLists(local);
  list("allowed", sites.allowed, (origin) => removeAllowedSite(local, origin));
  list("blocked", sites.blocked, (host) => unblockSite(local, host));
  await mode.refresh();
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

connect.addEventListener("click", () => {
  say(null);
  pairing = true;
  void render();
  void connectThisBrowser()
    // The reason stays unlogged: it could quote the flow's address.
    .catch(() => say("controlPairFailed"))
    .finally(() => {
      pairing = false;
      void render();
    });
});

restore.addEventListener("click", () => {
  say(null);
  // Asked first thing in the click, where Chrome still accepts the request.
  void chrome.permissions.request(ALL_SITES).then(() => render());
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
restore.textContent = text("accessRestore");
disconnect.textContent = text("controlDisconnect");
byId("mode-title").textContent = text("modeLabel");
byId("mode-ask-label").textContent = text("modeAsk");
byId("mode-skip-label").textContent = text("modeSkip");
byId("mode-skip-warning").textContent = text("skipWarning");
byId("mode-skip-confirm").textContent = text("skipConfirm");
byId("mode-skip-cancel").textContent = text("skipCancel");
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
