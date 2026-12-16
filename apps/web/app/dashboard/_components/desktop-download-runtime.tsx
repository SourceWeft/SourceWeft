"use client";
import { useEffect } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { desktopBridge, desktopDownloads } from "../../../lib/desktop-bridge";

/**
 * The desktop app saves files without any browser download bar, so the main window says where
 * a file went. The Hub and preview windows share this layout and leave it to the main window.
 */
export function DesktopDownloadRuntime() {
  const t = useTranslations("dashboardSettings.desktopDownload");
  useEffect(() => {
    if (
      !desktopBridge.isAvailable() ||
      window.top !== window ||
      /\/dashboard\/(hub-window|preview-window)/.test(location.pathname)
    )
      return;
    const subscription = desktopDownloads.onFinished(({ name, success }) => {
      if (success) toast.success(t("saved", { name }));
      else toast.error(t("failed", { name }));
    });
    // Without the event the file is still saved; there is only no message about it.
    subscription.catch((error) => console.error(error));
    return () => {
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [t]);
  return null;
}
