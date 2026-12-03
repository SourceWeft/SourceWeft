"use client";

import { useEffect, useRef } from "react";
import type { ChatInputWebPage } from "@sourceweft/sdk";
import { usePromptInputController } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import { addPendingWebPage } from "../../../../../lib/pending-web-pages";

/** The composer's own limit on images. */
const MAX_IMAGES = 8;

/**
 * Where captured content from outside the composer lands. Like
 * `ComposerInsertSlot`, the most recently mounted composer takes it.
 */
export type CaptureComposer = {
  addWebPage: (page: ChatInputWebPage) => boolean;
  addImage: (file: File) => boolean;
};

const composers: CaptureComposer[] = [];

export function getCaptureComposer(): CaptureComposer | null {
  return composers.at(-1) ?? null;
}

/** Mounted inside the composer's `PromptInputProvider`; renders nothing. */
export function ComposerCaptureSlot({ webPagesKey }: { webPagesKey: string }) {
  const controller = usePromptInputController();
  const latest = useRef({ controller, webPagesKey });
  latest.current = { controller, webPagesKey };

  useEffect(() => {
    const composer: CaptureComposer = {
      addWebPage: (page) =>
        addPendingWebPage(latest.current.webPagesKey, page).ok,
      addImage: (file) => {
        const { attachments } = latest.current.controller;
        if (attachments.files.length >= MAX_IMAGES) return false;
        attachments.add([file]);
        return true;
      },
    };
    composers.push(composer);
    return () => {
      const index = composers.indexOf(composer);
      if (index >= 0) composers.splice(index, 1);
    };
  }, []);

  return null;
}
