"use client";

import { useEffect, useRef } from "react";
import { usePromptInputController } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import type { ChatSendInput } from "./types";

/** A composed message that was not sent, on its way back into the composer. */
export type ComposerRestore = {
  id: string;
  content: string;
  images?: ChatSendInput["images"];
};

function imageToFile(
  image: NonNullable<ChatSendInput["images"]>[number],
  index: number,
) {
  const [header = "", payload = ""] = image.dataUrl.split(",", 2);
  const mimeType =
    image.mimeType ?? header.slice("data:".length).split(";")[0] ?? "";
  const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
  return new File([bytes], image.fileName ?? `image-${index + 1}`, {
    type: mimeType,
  });
}

/**
 * Mounted inside the composer's `PromptInputProvider`, after the editor; renders
 * nothing. Restored messages are added to what is already there, so newer input
 * is never overwritten. An untouched seed (the original text of a message being
 * edited) is replaced instead, as the restored message is the edit of it.
 */
export function ComposerRestoreSlot({
  restores,
  seedText,
  seedFileIds,
  onRestored,
}: {
  restores: ComposerRestore[];
  seedText: string;
  seedFileIds: string[];
  onRestored?: (id: string) => void;
}) {
  const controller = usePromptInputController();
  const applied = useRef(new Set<string>());

  useEffect(() => {
    // Wait for the next render when several are pending: each one has to see the
    // composer as the previous one left it.
    const restore = restores.find((item) => !applied.current.has(item.id));
    if (!restore) {
      return;
    }
    const { attachments, textInput } = controller;
    const untouched =
      textInput.value === seedText &&
      attachments.files.length === seedFileIds.length &&
      attachments.files.every((file) => seedFileIds.includes(file.id));
    if (!controller.appendContent(restore.content, { replace: untouched })) {
      return;
    }
    applied.current.add(restore.id);
    if (untouched) {
      attachments.clear();
    }
    attachments.add((restore.images ?? []).map(imageToFile));
    onRestored?.(restore.id);
  }, [controller, restores, seedText, seedFileIds, onRestored]);

  return null;
}
