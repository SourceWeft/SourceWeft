/**
 * What the extension may do beyond framing the app. `activeTab` covers a click
 * on the icon, a menu item or the shortcut; the panel's own buttons need the
 * all-sites permission, optional and asked for when first used (Chrome grants it
 * at install, see below).
 */
export const MANIFEST_ACCESS = {
  permissions: ["contextMenus", "activeTab", "scripting", "storage"],
  optional_host_permissions: ["<all_urls>"],
  commands: { _execute_action: {} },
};

/** The page that connects this browser and shows what control may use. */
export const CONTROL_PAGE = "browser-control.html";

/**
 * Browser control (Issue #810) is in the Chrome build only. `debugger` needs
 * Chrome 125 to reach cross-origin frames; `alarms` brings a stopped worker
 * back to its connection. Its page is the extension's options page, so the
 * icon's own menu and Chrome's extension settings both lead to it. All sites
 * are granted at install, as the agent may be sent to any of them.
 */
export function manifestAccess(browser: string) {
  if (browser !== "chrome")
    return { minimum_chrome_version: "116", ...MANIFEST_ACCESS };
  const { optional_host_permissions: allSites, ...access } = MANIFEST_ACCESS;
  return {
    minimum_chrome_version: "125",
    ...access,
    host_permissions: allSites,
    permissions: [
      ...access.permissions,
      "debugger",
      "identity",
      "tabGroups",
      "alarms",
    ],
    options_ui: { page: CONTROL_PAGE, open_in_tab: true },
  };
}
