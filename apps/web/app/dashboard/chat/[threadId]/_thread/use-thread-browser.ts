"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useBrowserHost } from "../../../../../lib/browser-host";
import { browserDevicesClient } from "../../../../../lib/sdk";
import type {
  ChatBrowserDevice,
  ChatBrowserPickerProps,
} from "../../_components/chat-browser-picker";

/**
 * The chat header's browser picker (Issue #810). `eligible` is the memory
 * control's gate (creator-only, private, non host-owned, top-level); the
 * server enforces the same rules. Outside the extension it is offered only
 * when the account has a connected browser. In the extension's side panel it
 * is always offered, with this browser's state, so the user can connect it
 * from the chat; a connection started here then picks it for this chat
 * (Issue #793).
 */
export function useThreadBrowser({
  eligible,
  threadId,
}: {
  eligible: boolean;
  threadId: string;
}): ChatBrowserPickerProps | null {
  const t = useTranslations("dashboardChat");
  const host = useBrowserHost();
  const hostDeviceId = host?.state.deviceId ?? null;
  const [devices, setDevices] = useState<ChatBrowserDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  // The user asked this chat to connect this browser, and it has not ended.
  const connectAsked = useRef(false);

  useEffect(() => {
    if (!eligible) {
      setSelectedDeviceId(null);
      return;
    }
    let active = true;
    void browserDevicesClient.getThreadBrowser(threadId).then(
      (binding) => {
        if (active) setSelectedDeviceId(binding.browser?.deviceId ?? null);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [eligible, threadId]);

  // Fetched again when this browser is newly paired, so that it is listed; the
  // chat's own choice is not read again, which could undo one just made.
  useEffect(() => {
    if (!eligible) {
      setDevices([]);
      return;
    }
    let active = true;
    void browserDevicesClient.list().then(
      (list) => {
        if (!active) return;
        setDevices(
          list.devices.map((device) => ({
            id: device.id,
            name: device.name,
            online: device.online,
          })),
        );
      },
      () => {
        if (active) setDevices([]);
      },
    );
    return () => {
      active = false;
    };
  }, [eligible, threadId, hostDeviceId]);

  const onSelect = useCallback(
    async (deviceId: string | null) => {
      setBusy(true);
      try {
        const { browser } = await browserDevicesClient.setThreadBrowser(
          threadId,
          { deviceId },
        );
        setSelectedDeviceId(browser?.deviceId ?? null);
      } catch {
        toast.error(t("thread.browserError"));
      } finally {
        setBusy(false);
      }
    },
    [threadId, t],
  );

  const failed = host?.state.failed ?? false;
  useEffect(() => {
    if (!connectAsked.current) return;
    if (failed) {
      connectAsked.current = false;
      return;
    }
    if (!eligible || !hostDeviceId) return;
    connectAsked.current = false;
    void onSelect(hostDeviceId);
  }, [eligible, failed, hostDeviceId, onSelect]);

  if (!eligible || (!host && devices.length === 0)) return null;
  return {
    devices,
    selectedDeviceId,
    onSelect,
    busy,
    thisBrowser: host
      ? {
          deviceId: hostDeviceId,
          access: host.state.access,
          connecting: host.state.connecting,
          failed,
          onConnect: () => {
            connectAsked.current = true;
            host.connect();
          },
        }
      : null,
  };
}
