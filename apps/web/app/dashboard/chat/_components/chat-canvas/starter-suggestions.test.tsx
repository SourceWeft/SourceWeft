// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  button,
  buttons,
  click,
  mountWithIntl,
  unmountAll,
} from "@/test/react";
import { StarterSuggestions } from "./starter-suggestions";

afterEach(unmountAll);

async function show(
  hasSelectedSources: boolean,
  disabled = false,
  canRead: readonly "text"[] = [],
) {
  const onAddSource = vi.fn();
  const onSelect = vi.fn();
  const { container } = await mountWithIntl(
    <StarterSuggestions
      addSourceDisabled={disabled}
      canRead={canRead}
      hasSelectedSources={hasSelectedSources}
      onAddSource={onAddSource}
      onSelect={onSelect}
    />,
  );
  const labels = [...container.querySelectorAll("button")].map((node) =>
    node.textContent?.trim(),
  );
  return { labels, onAddSource, onSelect };
}

it("offers questions that need no sources, and a way to add some", async () => {
  const { labels, onAddSource, onSelect } = await show(false);

  expect(labels).toEqual([
    "Add source",
    "What can you help me with?",
    "What's new in the latest iOS? Include links",
    "Compare three popular note-taking apps in a table",
    "Make me a four-week plan to learn Python",
  ]);

  await click(button("What can you help me with?"));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(
    "What can you help me with?",
  );
  expect(onAddSource).not.toHaveBeenCalled();

  await click(button("Add source"));
  expect(onAddSource).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledOnce();
});

it("offers the source questions once a source is selected", async () => {
  const { labels } = await show(true);

  expect(labels).toEqual([
    "Summarize the selected sources",
    "Compare the main claims across these documents",
    "What changed between these reports?",
    "List the strongest supporting evidence",
  ]);
});

it("cannot add a source before there is a workspace", async () => {
  await show(false, true);
  expect(buttons("Add source")[0]?.disabled).toBe(true);
});

it("offers questions about the page in a side panel that reads it", async () => {
  const { labels } = await show(false, false, ["text"]);

  expect(labels).toEqual([
    "Add source",
    "Summarize this page",
    "List the key points on the page",
    "What on this page deserves attention?",
  ]);
});
