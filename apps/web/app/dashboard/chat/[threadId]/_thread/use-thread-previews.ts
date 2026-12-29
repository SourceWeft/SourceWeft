"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import type {
  ArtifactPreviewRecord,
  CitationRecord,
} from "../../_components/chat-canvas";
import type { ArtifactListItem } from "../../_components/sources-hub";
import type { SourceItem } from "../../_components/source-types";
import { contentClient } from "../../../../../lib/sdk";
import type { OpenPreviews } from "../../../../../lib/on-screen";
import type { WorkfileDetail } from "./message-normalizers";

/**
 * The previews a message may refer to. Source, citation and file previews are
 * dialogs: they are visible while open and cover the artifact panel, which has
 * to be visible itself. Only a citation of a source has a chunk to name; a web
 * page or file citation hides the panel and names nothing.
 */
export function openPreviews(input: {
  artifactPanelVisible: boolean;
  previewArtifact: ArtifactListItem | null;
  previewCitation: CitationRecord | null;
  previewSource: SourceItem | null;
  previewWorkfile: WorkfileDetail | null;
}): OpenPreviews {
  const { previewCitation: citation, previewSource, previewWorkfile } = input;
  if (citation) {
    const fromSource =
      citation.sourceId && !citation.externalUri && !citation.fileReference;
    return {
      citationChunkId: fromSource ? citation.chunkId : null,
      panelVisible: true,
    };
  }
  if (previewSource || previewWorkfile) {
    return {
      sourceId: previewSource?.id,
      workfileId: previewWorkfile?.id,
      panelVisible: true,
    };
  }
  return {
    artifactId: input.previewArtifact?.id,
    panelVisible: input.artifactPanelVisible,
  };
}

export function useThreadPreviews({
  activeAssistantVersionId,
  displayedCitations,
  sourcesVisible,
  threadId,
  toggleSourcesVisible,
  workspaceId,
}: {
  activeAssistantVersionId: string | null;
  displayedCitations: CitationRecord[];
  sourcesVisible: boolean;
  threadId: string;
  toggleSourcesVisible: () => void;
  workspaceId: string | null;
}) {
  const t = useTranslations("dashboardChat");
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(
    null,
  );
  const [previewCitation, setPreviewCitation] = useState<CitationRecord | null>(
    null,
  );
  const [previewSource, setPreviewSource] = useState<SourceItem | null>(null);
  const [previewWorkfile, setPreviewWorkfile] = useState<WorkfileDetail | null>(
    null,
  );
  const [previewArtifact, setPreviewArtifact] =
    useState<ArtifactListItem | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<
    string | null
  >(null);

  const handleCitationClick = useCallback(
    (citation: CitationRecord) => {
      const citationIndex = displayedCitations.findIndex(
        (item) => item.chunkId === citation.chunkId,
      );
      setActiveCitationIndex(citationIndex >= 0 ? citationIndex + 1 : null);
      setPreviewSource(null);
      setPreviewWorkfile(null);
      setPreviewCitation(citation);
      if (!sourcesVisible) {
        toggleSourcesVisible();
      }
    },
    [displayedCitations, sourcesVisible, toggleSourcesVisible],
  );

  const handleArtifactPreview = useCallback(
    (artifact: ArtifactPreviewRecord) => {
      setPreviewSource(null);
      setPreviewWorkfile(null);
      setPreviewCitation(null);
      // Same row, two type sources: the UI contract keeps `artifactType` an
      // open string (capabilities own which types exist) while the generated
      // API client still spells it as a closed union.
      setPreviewArtifact(artifact as ArtifactListItem);
      if (!sourcesVisible) {
        toggleSourcesVisible();
      }
    },
    [sourcesVisible, toggleSourcesVisible],
  );

  const scrollToMessage = useCallback((messageId: string) => {
    const selector = `[data-chat-message-id="${CSS.escape(messageId)}"]`;
    setHighlightedMessageId(messageId);

    const scroll = () => {
      const target = document.querySelector(selector) as HTMLElement | null;
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    };

    window.requestAnimationFrame(scroll);
    window.setTimeout(scroll, 120);
    window.setTimeout(() => {
      setHighlightedMessageId((current) =>
        current === messageId ? null : current,
      );
    }, 1600);
  }, []);

  const handleSourceHubCitationOpen = useCallback(
    (citation: CitationRecord, context?: { messageId?: string }) => {
      setPreviewSource(null);
      setPreviewWorkfile(null);
      setPreviewCitation(citation);
      if (context?.messageId) {
        scrollToMessage(context.messageId);
      }
    },
    [scrollToMessage],
  );

  const handleSourcePreview = useCallback((source: SourceItem) => {
    setPreviewCitation(null);
    setPreviewWorkfile(null);
    setPreviewSource(source);
  }, []);

  const handleWorkfilePreview = useCallback(
    async (path: string) => {
      if (!workspaceId || !threadId) {
        toast.error(t("toasts.noThreadWorkspace"));
        return;
      }

      try {
        const result = await contentClient.getWorkingFile(
          workspaceId,
          threadId,
          path,
        );
        setPreviewCitation(null);
        setPreviewSource(null);
        setPreviewWorkfile(result.file);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t("toasts.workfileLoadFailed"),
        );
      }
    },
    [threadId, workspaceId, t],
  );

  useEffect(() => {
    setActiveCitationIndex(null);
    setPreviewCitation(null);
    setPreviewSource(null);
    setPreviewWorkfile(null);
  }, [activeAssistantVersionId]);

  return {
    activeCitationIndex,
    handleArtifactPreview,
    handleCitationClick,
    handleSourceHubCitationOpen,
    handleSourcePreview,
    handleWorkfilePreview,
    highlightedMessageId,
    previewArtifact,
    previewCitation,
    previewSource,
    previewWorkfile,
    scrollToMessage,
    setActiveCitationIndex,
    setPreviewArtifact,
    setPreviewCitation,
    setPreviewSource,
    setPreviewWorkfile,
  };
}
