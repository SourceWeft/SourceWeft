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
