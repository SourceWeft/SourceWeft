"use client";

import { Camera, ScanText } from "lucide-react";
import { useTranslations } from "next-intl";
import { PromptInputButton } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import { useCaptureHost } from "../../../../../lib/capture-host";

/**
 * Read the page beside the panel, or screenshot it. Only in the extension.
 * They carry their text: the composer hides them below the width where they
 * move into the "+" menu, so wherever they show there is room for it.
 */
export function ComposerCaptureButtons() {
  const t = useTranslations("dashboardChatCanvas");
  const request = useCaptureHost();
  if (!request) return null;

  return (
    <>
      {(
        [
          ["read", "composer.readPage", ScanText],
          ["screenshot", "composer.screenshot", Camera],
        ] as const
      ).map(([action, label, Icon]) => (
        <PromptInputButton
          className="h-8 gap-1.5 rounded-full px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          key={action}
          onClick={() => request(action)}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Icon className="size-4" />
          <span className="whitespace-nowrap text-xs">{t(label)}</span>
        </PromptInputButton>
      ))}
    </>
  );
}
