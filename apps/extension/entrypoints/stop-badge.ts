import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

/**
 * The in-page marker shown while browser control acts on a tab (Issue #810).
 * It is injected by the worker with `chrome.scripting`, reads nothing from the
 * page, keeps its contents in a closed shadow root, and touches no extension
 * storage. Its only effect is to send one stop message, which the worker
 * accepts only from a controlled tab's own content script.
 */

const HOST_ID = "__sourceweft_stop_badge__";
const STOP_MESSAGE = "sourceweft:browser-stop";

export default defineUnlistedScript(() => {
  if (document.getElementById(HOST_ID)) return;

  const message = (key: string, fallback: string) => {
    try {
      return chrome.i18n.getMessage(key) || fallback;
    } catch {
      return fallback;
    }
  };

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });

  const bar = document.createElement("div");
  bar.style.cssText =
    "display:flex;gap:8px;align-items:center;font:13px system-ui,sans-serif;" +
    "background:#1f2937;color:#fff;padding:6px 10px;border-radius:8px;" +
    "box-shadow:0 2px 8px rgba(0,0,0,.3);";

  const label = document.createElement("span");
  label.textContent = message("badgeUsing", "SourceWeft is using this tab");

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = message("badgeStop", "Stop");
  button.style.cssText =
    "font:inherit;cursor:pointer;border:0;border-radius:6px;padding:3px 10px;" +
    "background:#ef4444;color:#fff;";
  button.addEventListener("click", () => {
    try {
      void chrome.runtime.sendMessage({ type: STOP_MESSAGE });
    } catch {
      /* the page is being torn down; nothing to do */
    }
  });

  bar.append(label, button);
  root.append(bar);
  (document.documentElement || document.body).append(host);
});
