/**
 * What the extension may do beyond framing the app. `activeTab` covers a click
 * on the icon, a menu item or the shortcut; the panel's own buttons need the
 * optional all-sites permission, asked for when first used.
 */
export const MANIFEST_ACCESS = {
  permissions: ["contextMenus", "activeTab", "scripting", "storage"],
  optional_host_permissions: ["<all_urls>"],
  commands: { _execute_action: {} },
};

/**
 * Browser control (Issue #810) is in the Chrome build only. `debugger` needs
 * Chrome 125 to reach cross-origin frames; `alarms` brings a stopped worker
 * back to its connection.
 */
export function manifestAccess(browser: string) {
  if (browser !== "chrome")
    return { minimum_chrome_version: "116", ...MANIFEST_ACCESS };
  return {
    minimum_chrome_version: "125",
    ...MANIFEST_ACCESS,
    permissions: [
      ...MANIFEST_ACCESS.permissions,
      "debugger",
      "identity",
      "tabGroups",
      "alarms",
    ],
  };
}
