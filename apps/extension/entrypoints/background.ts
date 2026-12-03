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

export default defineBackground({
  main() {
    // Replaced at build time, so other builds carry none of it.
    if (
      (import.meta as unknown as { env: { BROWSER: string } }).env.BROWSER ===
      "chrome"
    )
      setUpBrowserControl();

    // Handled here rather than with `openPanelOnActionClick`: only a click that
    // reaches `onClicked` grants `activeTab`, which page capture needs.
    chrome.action.onClicked.addListener((tab) => {
      void chrome.sidePanel.open({ windowId: tab.windowId });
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
      });
    });

    // The worker reads no page. It records what was asked; the panel does it,
    // after consent, with the access this click granted.
    chrome.contextMenus.onClicked.addListener((info, tab) => {
      if (!tab?.id) return;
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
