// @vitest-environment jsdom
import { createElement } from "react";
import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, test, vi } from "vitest";
import { PromptInputProvider } from "@sourceweft/ui-web/components/ai-elements/prompt-input";
import { click, mountWithIntl, unmountAll } from "@/test/react";
import { ComposerMoreMenu } from "./composer-more-menu";

// The task form needs the app's query cache; here only its opening matters.
vi.mock("../../../scheduled/_components/task-form-dialog", () => ({
  TaskFormDialog: (props: { workspaceId: string; seedPrompt: string }) =>
    createElement("output", null, `${props.workspaceId}:${props.seedPrompt}`),
}));

afterEach(unmountAll);

test("Run on a schedule opens the task form with the draft", async () => {
  const view = await mountWithIntl(
    createElement(
      PromptInputProvider,
      { initialInput: "weekly digest" },
      createElement(ComposerMoreMenu, {
        captures: false,
        scheduleWorkspaceId: "workspace-1",
      }),
    ),
  );
  await act(async () => {
    view.container
      .querySelector("button")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((element) => element.textContent?.trim() === "Run on a schedule");
  assert.ok(item);
  await click(item);
  assert.equal(
    view.container.querySelector("output")?.textContent,
    "workspace-1:weekly digest",
  );
});
