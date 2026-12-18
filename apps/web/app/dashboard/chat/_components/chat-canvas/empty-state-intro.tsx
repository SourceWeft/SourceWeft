"use client";

import { useTranslations } from "next-intl";
import type { PageReadKind } from "@sourceweft/contracts/on-screen";

/**
 * The empty chat's heading and description. The loading skeleton renders it
 * too, so the text paints with the first frame and the loaded page repeats it
 * unchanged.
 */
export function EmptyStateIntro() {
  const t = useTranslations("dashboardChatCanvas");
  return (
    <div className="space-y-3">
      <h1 className="chat-empty-title max-w-2xl text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
        {t("emptyState.title")}
      </h1>
      <p className="chat-empty-description max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base">
        {t("emptyState.description")}
      </p>
    </div>
  );
}

/**
 * The starter suggestions, in the order they are offered. A click sends one at
 * once, so each has to work with what is selected: without a source, asking
 * about "these documents" only gets a failed search back.
 */
export const STARTER_SUGGESTION_KEYS = {
  withoutSources: [
    "emptyState.suggestions.capabilities",
    "emptyState.suggestions.whatsNew",
    "emptyState.suggestions.compareTools",
    "emptyState.suggestions.makePlan",
  ],
  withSources: [
    "emptyState.suggestions.summarize",
    "emptyState.suggestions.compareClaims",
    "emptyState.suggestions.whatChanged",
    "emptyState.suggestions.strongestEvidence",
  ],
  // A new chat in a side panel that can read the page beside it (#793).
  sidePanel: [
    "emptyState.suggestions.pageSummarize",
    "emptyState.suggestions.pageKeyPoints",
    "emptyState.suggestions.pageAttention",
  ],
} as const;

/**
 * Which suggestions to offer. Questions about the page only where the side
 * panel can read its text; the web app and the 0.2.2 extension keep the rest.
 */
export function starterSuggestionKeys(input: {
  hasSelectedSources: boolean;
  canRead: readonly PageReadKind[];
}) {
  if (input.canRead.includes("text")) return STARTER_SUGGESTION_KEYS.sidePanel;
  return input.hasSelectedSources
    ? STARTER_SUGGESTION_KEYS.withSources
    : STARTER_SUGGESTION_KEYS.withoutSources;
}

/**
 * Whether the new-chat canvas is still on its way. The draft context can be
 * ready before the workspace is, and the reverse.
 */
export function isNewChatCanvasPending({
  workspaceId,
  hasWorkspaceHydrated,
  visitedContextCount,
  hasContextError,
}: {
  workspaceId: string | null | undefined;
  hasWorkspaceHydrated: boolean;
  visitedContextCount: number;
  hasContextError: boolean;
}) {
  if (hasContextError) return false;
  return workspaceId ? visitedContextCount === 0 : !hasWorkspaceHydrated;
}
