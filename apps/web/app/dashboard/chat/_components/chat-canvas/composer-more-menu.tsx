"use client";

import { CalendarClock, Camera, FileText, ImageIcon, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  PromptInputButton,
  usePromptInputAttachments,
} from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import { useCaptureHost } from "../../../../../lib/capture-host";
import { useScheduleFromComposer } from "../../../scheduled/_components/composer-schedule-button";

/**
 * A narrow composer's "+": the actions that each have their own button when
 * there is room (schedule, image, and the extension's page captures).
 */
export function ComposerMoreMenu({
  captures,
  scheduleWorkspaceId,
}: {
  captures: boolean;
  scheduleWorkspaceId: string | null;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const tScheduled = useTranslations("dashboardScheduled");
  const attachments = usePromptInputAttachments();
  const request = useCaptureHost();
  const schedule = useScheduleFromComposer(scheduleWorkspaceId);

  return (
    <div className="hidden @max-[26rem]:flex">
      {/* Not modal: an item may open the task dialog, which takes focus. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <PromptInputButton
            className="size-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <Plus className="size-4" />
            <span className="sr-only">{t("composer.more")}</span>
          </PromptInputButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48" side="top">
          <DropdownMenuItem onSelect={() => attachments.openFileDialog()}>
            <ImageIcon className="size-4" />
            {t("composer.addImage")}
          </DropdownMenuItem>
          {captures && request ? (
            <>
              <DropdownMenuItem onSelect={() => request("read")}>
                <FileText className="size-4" />
                {t("composer.readPage")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => request("screenshot")}>
                <Camera className="size-4" />
                {t("composer.screenshot")}
              </DropdownMenuItem>
            </>
          ) : null}
          {scheduleWorkspaceId ? (
            <DropdownMenuItem onSelect={schedule.open}>
              <CalendarClock className="size-4" />
              {tScheduled("composer.schedule")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {schedule.dialog}
    </div>
  );
}
