import {
  type FrameEvent,
  type FrameState,
  isReadyMessage,
  nextFrameState,
} from "../../lib/frame-state";
import { targets } from "../../lib/targets";

const READY_TIMEOUT_MS = 30_000;
const { appUrl, webOrigin } = targets(
  (import.meta as unknown as { env: Record<string, string | undefined> }).env,
);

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

window.addEventListener("message", (event) => {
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

retry.textContent = chrome.i18n.getMessage("retry");
retry.addEventListener("click", load);
load();
