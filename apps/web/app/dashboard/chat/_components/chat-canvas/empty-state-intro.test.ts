import { expect, it } from "vitest";

import {
  isNewChatCanvasPending,
  STARTER_SUGGESTION_KEYS,
  starterSuggestionKeys,
} from "./empty-state-intro";

const base = {
  workspaceId: "w1",
  hasWorkspaceHydrated: true,
  visitedContextCount: 1,
  hasContextError: false,
};

it("is pending until both the workspace and a draft context are there", () => {
  expect(isNewChatCanvasPending(base)).toBe(false);
  expect(isNewChatCanvasPending({ ...base, visitedContextCount: 0 })).toBe(
    true,
  );
  // The context can be ready first.
  expect(
    isNewChatCanvasPending({
      ...base,
      workspaceId: null,
      hasWorkspaceHydrated: false,
    }),
  ).toBe(true);
});

it("stops waiting on an error or when hydration found no workspace", () => {
  expect(
    isNewChatCanvasPending({
      ...base,
      visitedContextCount: 0,
      hasContextError: true,
    }),
  ).toBe(false);
  expect(isNewChatCanvasPending({ ...base, workspaceId: null })).toBe(false);
});

it("suggestions stay the same in 0.2.2 and in the web app", () => {
  for (const canRead of [[], ["screenshot"]] as const) {
    expect(starterSuggestionKeys({ hasSelectedSources: false, canRead })).toBe(
      STARTER_SUGGESTION_KEYS.withoutSources,
    );
    expect(starterSuggestionKeys({ hasSelectedSources: true, canRead })).toBe(
      STARTER_SUGGESTION_KEYS.withSources,
    );
  }
});

it("a side panel that reads page text offers questions about the page", () => {
  for (const hasSelectedSources of [false, true]) {
    expect(
      starterSuggestionKeys({ hasSelectedSources, canRead: ["text"] }),
    ).toBe(STARTER_SUGGESTION_KEYS.sidePanel);
  }
});

it("the page questions end like the other question suggestions", async () => {
  const zhCN = (await import("@/messages/zh-CN.json")).default;
  const en = (await import("@/messages/en.json")).default;
  expect(en.dashboardChatCanvas.emptyState.suggestions.pageAttention).toMatch(
    /\?$/,
  );
  expect(zhCN.dashboardChatCanvas.emptyState.suggestions.pageAttention).toMatch(
    /？$/,
  );
});
