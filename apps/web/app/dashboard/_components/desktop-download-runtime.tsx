"use client";
import { useEffect } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { desktopBridge, desktopDownloads } from "../../../lib/desktop-bridge";

type FinishedDownload = { name: string; success: boolean };

const CHANNEL = "sourceweft:desktop-download";

function openChannel() {
  return typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel(CHANNEL);
}

/**
 * The desktop app saves files without any browser download bar, so the main window says where
 * a file went. The preview window opens on top of the main window, so it says so as well; it
 * may not listen to native events, and hears about the download from the main window. The Hub
 * opens beside the main window and leaves the message to it.
 */
export function DesktopDownloadRuntime() {
  const t = useTranslations("dashboardSettings.desktopDownload");
  useEffect(() => {
    if (
      !desktopBridge.isAvailable() ||
      window.top !== window ||
      location.pathname.startsWith("/dashboard/hub-window")
    )
      return;
    const show = ({ name, success }: FinishedDownload) => {
      if (success) toast.success(t("saved", { name }));
      else toast.error(t("failed", { name }));
    };
    const channel = openChannel();
    if (location.pathname.startsWith("/dashboard/preview-window")) {
      if (channel)
        channel.onmessage = (event: MessageEvent<FinishedDownload>) =>
          show(event.data);
      return () => channel?.close();
    }
    const subscription = desktopDownloads.onFinished((download) => {
      show(download);
      channel?.postMessage(download);
    });
    // Without the event the file is still saved; there is only no message about it.
    subscription.catch((error) => console.error(error));
    return () => {
      channel?.close();
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [t]);
  return null;
}
