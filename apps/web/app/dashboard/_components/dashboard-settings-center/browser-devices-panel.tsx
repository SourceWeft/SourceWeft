"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { BrowserDevice } from "@sourceweft/contracts/browser";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import { browserDevicesClient } from "../../../../lib/sdk";

/** The browsers paired with this account, each of which can be disconnected. */
export function BrowserDevicesPanel() {
  const t = useTranslations("dashboardSettings");
  const locale = useLocale();
  const [devices, setDevices] = useState<BrowserDevice[] | null>(null);
  const [error, setError] = useState<"load" | "disconnect" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    browserDevicesClient.list().then(
      (response) => {
        if (active) setDevices(response.devices);
      },
      () => {
        if (active) setError("load");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function disconnect(deviceId: string) {
    setBusyId(deviceId);
    setError(null);
    try {
      await browserDevicesClient.revoke(deviceId);
      setDevices(
        (current) =>
          current?.filter((device) => device.id !== deviceId) ?? null,
      );
    } catch {
      setError("disconnect");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{t("browsers.title")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("browsers.description")}
        </p>
      </div>
      {devices === null ? (
        error !== "load" && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("browsers.loading")}
          </p>
        )
      ) : devices.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("browsers.empty")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {devices.map((device) => (
            <li key={device.id} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{device.name}</p>
                <p className="text-xs text-muted-foreground">
                  {device.online ? t("browsers.online") : t("browsers.offline")}
                  {" · "}
                  {t("browsers.added", {
                    date: new Date(device.createdAt).toLocaleDateString(locale),
                  })}
                </p>
              </div>
              <Button
                disabled={busyId !== null}
                onClick={() => void disconnect(device.id)}
                size="sm"
                type="button"
                variant="outline"
              >
                {busyId === device.id
                  ? t("browsers.disconnecting")
                  : t("browsers.disconnect")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error === "load"
            ? t("browsers.loadError")
            : t("browsers.disconnectError")}
        </p>
      )}
    </section>
  );
}
