import { defineConfig } from "wxt";
import { MANIFEST_ACCESS } from "./lib/manifest";
import { targets } from "./lib/targets";

export default defineConfig({
  browser: "chrome",
  dev: {
    server: {
      port: 3002,
    },
  },
  targetBrowsers: ["chrome", "edge"],
  manifestVersion: 3,
  manifest: () => ({
    name: "SourceWeft",
    description: "__MSG_extensionDescription__",
    default_locale: "en",
    minimum_chrome_version: "116",
    host_permissions: targets(process.env).hostPermissions,
    ...MANIFEST_ACCESS,
    icons: {
      16: "icon-16.png",
      32: "icon-32.png",
      48: "icon-48.png",
      128: "icon-128.png",
    },
    action: {
      default_title: "__MSG_actionTitle__",
      default_icon: {
        16: "icon-16.png",
        32: "icon-32.png",
        48: "icon-48.png",
        128: "icon-128.png",
      },
    },
  }),
});
