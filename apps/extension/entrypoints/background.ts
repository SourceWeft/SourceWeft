import { defineBackground } from "wxt/utils/define-background";

export default defineBackground({
  main() {
    // Handled here rather than with `openPanelOnActionClick`: only a click that
    // reaches `onClicked` grants `activeTab`, which page capture will need.
    chrome.action.onClicked.addListener((tab) => {
      void chrome.sidePanel.open({ windowId: tab.windowId });
    });
  },
});
