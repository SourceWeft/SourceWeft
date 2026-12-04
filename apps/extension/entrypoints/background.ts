import { defineBackground } from "wxt/utils/define-background";
import { setUpBrowserControl } from "../lib/browser-worker";
import type { CaptureAction } from "../lib/capture-request";

const MENUS: Array<{
  id: CaptureAction;
  title: string;
  contexts: ["page" | "selection" | "link", ...("page" | "selection")[]];
}> = [
  { id: "read", title: "menuRead", contexts: ["page", "selection"] },
  { id: "screenshot", title: "menuScreenshot", contexts: ["page"] },
  { id: "link", title: "menuSaveLink", contexts: ["link"] },
];

/** Browser control (Chrome only) adds this item alongside the stage-2 menus. */
const HAND_TO_AGENT = "handToAgent";
/** And this one to the icon's own menu: the way to its page. */
const OPEN_CONTROL = "openBrowserControl";

export default defineBackground({
  main() {
    const isChrome =
      (import.meta as unknown as { env: { BROWSER: string } }).env.BROWSER ===
      "chrome";
    // Replaced at build time, so other builds carry none of it.
    const control = isChrome ? setUpBrowserControl() : undefined;

    // Handled here rather than with `openPanelOnActionClick`: only a click that
    // reaches `onClicked` grants `activeTab`, which page capture needs.
    chrome.action.onClicked.addListener((tab) => {
      void chrome.sidePanel.open({ windowId: tab.windowId });
    });

    // Here as well as in the panel, which may be closed when access is
    // withdrawn in Chrome's settings.
    chrome.permissions.onRemoved.addListener(() => {
      void chrome.storage.local.remove("captureSites");
    });

    chrome.runtime.onInstalled.addListener(() => {
      chrome.contextMenus.removeAll(() => {
        for (const { id, title, contexts } of MENUS) {
          chrome.contextMenus.create({
            id,
            title: chrome.i18n.getMessage(title),
            contexts,
          });
        }
        if (isChrome) {
          chrome.contextMenus.create({
            id: HAND_TO_AGENT,
            title: chrome.i18n.getMessage("menuHandToAgent"),
            contexts: ["page"],
          });
          chrome.contextMenus.create({
            id: OPEN_CONTROL,
            title: chrome.i18n.getMessage("browserControlEntry"),
            contexts: ["action"],
          });
        }
      });
    });

    // The worker reads no page. It records what was asked; the panel does it,
    // after consent, with the access this click granted.
    chrome.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId === OPEN_CONTROL) {
        void chrome.runtime.openOptionsPage();
        return;
      }
      if (!tab?.id) return;
      // Handing a tab to the agent moves it into the agent group; no capture.
      if (info.menuItemId === HAND_TO_AGENT) {
        control?.handToAgent(tab.id);
        return;
      }
      // First, while the click still counts as a user gesture.
      void chrome.sidePanel.open({ windowId: tab.windowId });
      void chrome.storage.session.set({
        [`capture:${tab.windowId}`]: {
          action: info.menuItemId as CaptureAction,
          tabId: tab.id,
          windowId: tab.windowId,
          pageUrl: tab.url ?? "",
          linkUrl: info.linkUrl,
          linkText: info.selectionText,
          at: Date.now(),
        },
      });
    });
  },
});
