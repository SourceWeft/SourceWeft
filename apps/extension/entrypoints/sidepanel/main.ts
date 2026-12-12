import {
  type FrameEvent,
  type FrameState,
  isReadyMessage,
  nextFrameState,
} from "../../lib/frame-state";
import { readWebMessage } from "../../lib/delivery";
import { targets } from "../../lib/targets";
import { setUpBrowserBar } from "./browser-bar";
import { setUpCapture } from "./capture";
import { syncPanelBar } from "./overlays";

const READY_TIMEOUT_MS = 30_000;
const env = (
  import.meta as unknown as { env: Record<string, string | undefined> }
).env;
const { appUrl, webOrigin } = targets(env);

const frame = document.getElementById("app") as HTMLIFrameElement;
const status = document.getElementById("status") as HTMLElement;
const statusText = document.getElementById("status-text") as HTMLElement;
const retry = document.getElementById("retry") as HTMLButtonElement;

const MESSAGE_KEYS = {
  loading: "loading",
  offline: "offline",
  failed: "failed",
} as const;

let state: FrameState = "loading";
let timer: number | undefined;

function dispatch(event: FrameEvent) {
  state = nextFrameState(state, event);
  status.hidden = state === "ready";
  syncPanelBar();
  if (state !== "ready") {
    statusText.textContent = chrome.i18n.getMessage(MESSAGE_KEYS[state]);
  }
  retry.hidden = state === "loading" || state === "ready";
}

function load() {
  window.clearTimeout(timer);
  if (!navigator.onLine) {
    dispatch("offline");
    return;
  }
  dispatch("load");
  frame.src = appUrl;
  timer = window.setTimeout(() => dispatch("timeout"), READY_TIMEOUT_MS);
}

const capture = setUpCapture({
  post: (message) => frame.contentWindow?.postMessage(message, webOrigin),
});

window.addEventListener("message", (event) => {
  const fromApp = readWebMessage(event, {
    origin: webOrigin,
    frame: frame.contentWindow,
  });
  if (fromApp) capture.onWebEvent(fromApp);
  if (
    isReadyMessage(event, { origin: webOrigin, frame: frame.contentWindow })
  ) {
    window.clearTimeout(timer);
    dispatch("ready");
  }
});
window.addEventListener("offline", () => dispatch("offline"));
window.addEventListener("online", () => {
  if (state === "offline") load();
});

// Replaced at build time, so other builds carry none of it.
if (
  (import.meta as unknown as { env: { BROWSER: string } }).env.BROWSER ===
  "chrome"
) {
  setUpBrowserBar(webOrigin);
}

retry.textContent = chrome.i18n.getMessage("retry");
retry.addEventListener("click", load);
load();
