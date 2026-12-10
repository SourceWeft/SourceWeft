import { ALL_SITES } from "../../lib/browser-worker";
import { connectThisBrowser } from "../../lib/connect";
import { readCredential } from "../../lib/control-state";
import { bindModeControl } from "../../lib/mode-control";
import { panelBrowserState } from "../../lib/panel-state";

/** The offer to connect was put away (`storage.local`). */
const DISMISSED_KEY = "browserConnectDismissed";

const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

/**
 * The panel's browser-control bar (Issue #810): connect this browser, restore
 * all-sites access, or choose the approval mode. It sits outside the framed web
 * app and acts only on clicks on its own elements; no window message reaches it.
 * Chrome build only.
 */
export function setUpBrowserBar() {
  const local = chrome.storage.local;
  const connect = byId<HTMLButtonElement>("browser-connect-button");
  const dismiss = byId<HTMLButtonElement>("browser-connect-dismiss");
  const restore = byId<HTMLButtonElement>("browser-access-restore");
  const error = byId("browser-connect-error");
  const mode = bindModeControl(
    {
      select: byId<HTMLSelectElement>("browser-mode-select"),
      confirm: byId("browser-mode-confirm"),
      confirmButton: byId<HTMLButtonElement>("browser-mode-confirm-skip"),
      cancelButton: byId<HTMLButtonElement>("browser-mode-cancel-skip"),
    },
    { local },
  );

  // Only the latest render writes: an earlier one may finish after it.
  let latest = 0;
  async function render() {
    const current = ++latest;
    const paired = (await readCredential(local)) !== null;
    const access = await chrome.permissions.contains(ALL_SITES);
    const dismissed = (await local.get(DISMISSED_KEY))[DISMISSED_KEY] === true;
    if (current !== latest) return;
    const state = panelBrowserState({
      chrome: true,
      paired,
      access,
      dismissed,
    });
    byId("browser-bar").hidden = state === "hidden";
    byId("browser-connect").hidden = state !== "connect";
    byId("browser-access").hidden = state !== "access";
    byId("browser-mode").hidden = state !== "mode";
    if (state !== "connect") error.textContent = "";
    // A question left open does not wait for the next connection.
    if (state === "mode") await mode.refresh();
    else mode.cancel();
  }

  connect.addEventListener("click", () => {
    error.textContent = "";
    connect.disabled = true;
    void connectThisBrowser()
      // The reason stays unlogged: it could quote the flow's address.
      .catch(() => (error.textContent = text("panelConnectFailed")))
      .finally(() => {
        connect.disabled = false;
        void render();
      });
  });

  dismiss.addEventListener("click", () => {
    void local.set({ [DISMISSED_KEY]: true });
  });

  restore.addEventListener("click", () => {
    // Asked first thing in the click, where Chrome still accepts the request.
    void chrome.permissions.request(ALL_SITES).then(() => render());
  });

  connect.textContent = text("panelConnect");
  dismiss.textContent = text("panelConnectDismiss");
  byId("browser-access-text").textContent = text("accessMissing");
  restore.textContent = text("accessRestore");
  byId("browser-mode-label").textContent = text("modeLabel");
  byId("browser-mode-ask").textContent = text("modeAsk");
  byId("browser-mode-skip").textContent = text("modeSkip");
  byId("browser-mode-warning").textContent = text("skipWarning");
  byId("browser-mode-confirm-skip").textContent = text("skipConfirm");
  byId("browser-mode-cancel-skip").textContent = text("skipCancel");

  const refresh = () => void render();
  local.onChanged.addListener(refresh);
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  refresh();
}
