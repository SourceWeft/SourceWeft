"use client";

import { useTranslations } from "next-intl";
import { Monitor } from "lucide-react";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import { cn } from "@sourceweft/ui-web/lib/utils";

/** A device id is never empty, so this sentinel cannot collide with one. */
const NONE_VALUE = "__none__";

export type ChatBrowserDevice = {
  id: string;
  name: string;
  online: boolean;
};

/**
 * The per-chat browser control, shown in the chat header only to the chat's
 * creator, on a private top-level chat, and only when the account has at least
 * one connected browser (Issue #810). Choosing one binds it for this chat;
 * "No browser" clears the binding.
 */
export type ChatBrowserPickerProps = {
  devices: ChatBrowserDevice[];
  selectedDeviceId: string | null;
  onSelect: (deviceId: string | null) => void | Promise<void>;
  busy?: boolean;
};

export function ChatBrowserPicker({
  devices,
  selectedDeviceId,
  onSelect,
  busy = false,
}: ChatBrowserPickerProps) {
  const t = useTranslations("dashboardChatCanvas");
  const selected =
    devices.find((device) => device.id === selectedDeviceId) ?? null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className="size-8 shrink-0"
          size="icon-sm"
          variant="ghost"
          type="button"
          title={t("header.browser.label")}
          disabled={busy}
        >
          <span className="relative inline-flex">
            <Monitor className="size-4" />
            {selected ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute -right-0.5 -top-0.5 size-1.5 rounded-full ring-1 ring-background",
                  selected.online ? "bg-emerald-500" : "bg-muted-foreground",
                )}
              />
            ) : null}
          </span>
          <span className="sr-only">{t("header.browser.label")}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>{t("header.browser.heading")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={selectedDeviceId ?? NONE_VALUE}
          onValueChange={(value) => {
            if (busy) return;
            void onSelect(value === NONE_VALUE ? null : value);
          }}
        >
          <DropdownMenuRadioItem value={NONE_VALUE}>
            {t("header.browser.none")}
          </DropdownMenuRadioItem>
          {devices.map((device) => (
            <DropdownMenuRadioItem key={device.id} value={device.id}>
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span className="truncate">{device.name}</span>
                <span
                  className={cn(
                    "shrink-0 text-xs",
                    device.online
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground",
                  )}
                >
                  {device.online
                    ? t("header.browser.online")
                    : t("header.browser.offline")}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
