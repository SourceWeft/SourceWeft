import type { BrowserStateMessage } from "@sourceweft/contracts";
import { createBrowserHost } from "../../lib/browser-host";
import { ALL_SITES } from "../../lib/browser-worker";
import { connectThisBrowser } from "../../lib/connect";
import { readCredential } from "../../lib/control-state";
import { bindModeControl } from "../../lib/mode-control";
import { panelBrowserState } from "../../lib/panel-state";
import { isSignedIn } from "../../lib/session";

/** The offer to connect was answered (`storage.local`). */
const DISMISSED_KEY = "browserConnectDismissed";

/** How often the offer looks for a sign-in or a sign-out. */
const SESSION_CHECK_MS = 3_000;

const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

/**
 * The panel's own browser controls (Issue #810): offer to connect this browser,
 * restore all-sites access, or choose the approval mode. They sit outside the
 * framed web app and act only on clicks on their own elements. The framed app
 * hears this browser's state and may ask for the same connection
 * (`browser-host.ts`): the way in once the one-time offer has been answered
 * (Issue #793). Chrome build only.
 */
export function setUpBrowserBar(
  webOrigin: string,
  app: { post: (message: BrowserStateMessage) => void },
) {
  const local = chrome.storage.local;
  // One pairing at a time, whether the offer or the chat asked for it.
  let pairing: Promise<void> | null = null;
  const pairOnce = () =>
    (pairing ??= connectThisBrowser().finally(() => {
      pairing = null;
      void render();
    }));
  const host = createBrowserHost({
    readState: async () => {
      const credential = await readCredential(local);
      return {
        paired: credential !== null,
        deviceId: credential?.id ?? null,
        access: await chrome.permissions.contains(ALL_SITES),
      };
    },
    connect: () => {
      const done = pairOnce();
      void render();
      return done;
    },
    post: app.post,
  });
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
  let sessionCheck: number | undefined;
  async function render() {
    const current = ++latest;
    const paired = (await readCredential(local)) !== null;
    const access = await chrome.permissions.contains(ALL_SITES);
    const dismissed = (await local.get(DISMISSED_KEY))[DISMISSED_KEY] === true;
    // No event tells the panel of a sign-in, so it looks while it may offer.
    const offering = !paired && !dismissed;
    const signedIn =
      offering &&
      (await isSignedIn((url, init) => fetch(url, init), webOrigin));
    if (current !== latest) return;
    window.clearTimeout(sessionCheck);
    if (offering)
      sessionCheck = window.setTimeout(() => void render(), SESSION_CHECK_MS);
    // Connected from here or from the settings page: that answers the offer.
    if (paired && !dismissed) void local.set({ [DISMISSED_KEY]: true });
    const state = panelBrowserState({
      chrome: true,
      paired,
      access,
      dismissed,
      signedIn,
    });
    byId("browser-connect").hidden = state !== "connect";
    byId("browser-access").hidden = state !== "access";
    byId("browser-mode").hidden = state !== "mode";
    connect.disabled = pairing !== null;
    if (state !== "connect") error.textContent = "";
    // A question left open does not wait for the next connection.
    if (state === "mode") await mode.refresh();
    else mode.cancel();
  }

  connect.addEventListener("click", () => {
    error.textContent = "";
    // Started first thing in the click, before anything is awaited.
    const done = pairOnce();
    void render();
    // The reason stays unlogged: it could quote the flow's address.
    void done.catch(() => (error.textContent = text("panelConnectFailed")));
  });

  dismiss.addEventListener("click", () => {
    void local.set({ [DISMISSED_KEY]: true });
  });

  restore.addEventListener("click", () => {
    // Asked first thing in the click, where Chrome still accepts the request.
    void chrome.permissions.request(ALL_SITES).then(() => render());
  });

  byId("browser-connect-title").textContent = text("panelConnect");
  byId("browser-connect-body").textContent = text("panelConnectBody");
  connect.textContent = text("panelConnectAction");
  dismiss.textContent = text("panelConnectDismiss");
  byId("browser-access-text").textContent = text("accessMissing");
  restore.textContent = text("accessRestore");
  byId("browser-mode-label").textContent = text("modeLabel");
  byId("browser-mode-ask").textContent = text("panelModeAsk");
  byId("browser-mode-skip").textContent = text("panelModeSkip");
  byId("browser-mode-warning").textContent = text("skipWarning");
  byId("browser-mode-confirm-skip").textContent = text("skipConfirm");
  byId("browser-mode-cancel-skip").textContent = text("skipCancel");

  const refresh = () => {
    void render();
    void host.report().catch(() => undefined);
  };
  local.onChanged.addListener(refresh);
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  refresh();
  return host;
}
