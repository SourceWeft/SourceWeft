"use client";

import { Camera, FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { PromptInputButton } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import { useCaptureHost } from "../../../../../lib/capture-host";

/** Read the page beside the panel, or screenshot it. Only in the extension. */
export function ComposerCaptureButtons() {
  const t = useTranslations("dashboardChatCanvas");
  const request = useCaptureHost();
  if (!request) return null;

  return (
    <>
      {(
        [
          ["read", "composer.readPage", FileText],
          ["screenshot", "composer.screenshot", Camera],
        ] as const
      ).map(([action, label, Icon]) => (
        <PromptInputButton
          className="size-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          key={action}
          onClick={() => request(action)}
          size="icon-sm"
          tooltip={t(label)}
          type="button"
          variant="ghost"
        >
          <Icon className="size-4" />
          <span className="sr-only">{t(label)}</span>
        </PromptInputButton>
      ))}
    </>
  );
}
