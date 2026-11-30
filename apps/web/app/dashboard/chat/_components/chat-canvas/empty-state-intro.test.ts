import { expect, it } from "vitest";

import { isNewChatCanvasPending } from "./empty-state-intro";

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
