import { defineConfig } from "wxt";
import { manifestAccess } from "./lib/manifest";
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
  manifest: ({ browser }) => {
    // Taken out of the spread so that it adds to the app's own hosts.
    const {
      host_permissions = [],
      ...access
    }: { host_permissions?: string[] } & ReturnType<typeof manifestAccess> =
      manifestAccess(browser);
    return {
      name: "SourceWeft",
      description: "__MSG_extensionDescription__",
      default_locale: "en",
      host_permissions: [
        ...targets(process.env).hostPermissions,
        ...host_permissions,
      ],
      ...access,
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
    };
  },
});
