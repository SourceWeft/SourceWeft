// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
  addPendingWebPage,
  getPendingWebPages,
  setPendingWebPages,
} from "@/lib/pending-web-pages";
import { click, flush, mountWithIntl, unmountAll } from "@/test/react";
import { Composer } from "./composer";

const KEY = "thread:t1";

afterEach(async () => {
  await unmountAll();
  setPendingWebPages(KEY, []);
});

function addPage(title = "Release notes") {
  addPendingWebPage(KEY, {
    url: "https://example.com/notes",
    title,
    text: "The body of the page.",
    kind: "selection",
    truncated: true,
  });
}

const slot = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>(
    'button[aria-label="Stop"], button[aria-label="Submit"]',
  )!;

const removeButton = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove Release notes"]',
  )!;

test("an attached page is shown with what it holds", async () => {
  addPage();
  const view = await mountWithIntl(
    createElement(Composer, { webPagesKey: KEY }),
  );
  const text = view.container.textContent!;
  for (const part of [
    "Release notes",
    "example.com",
    "21 characters",
    "Selection",
    "Truncated",
    "The body of the page.",
  ])
    expect(text).toContain(part);
});

test("a page alone can be sent, by button and by Enter", async () => {
  addPage();
  const onSubmit = vi.fn();
  const view = await mountWithIntl(
    createElement(Composer, { onSubmit, webPagesKey: KEY }),
  );
  await click(slot(view.container));
  await flush(5);
  expect(onSubmit).toHaveBeenCalledTimes(1);
  await act(async () => {
    view.container
      .querySelector('[data-prompt-input-editor="true"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
  });
  await flush(5);
  expect(onSubmit).toHaveBeenCalledTimes(2);
  // Submitting does not drop the page: whoever sends it takes it from the store.
  expect(getPendingWebPages(KEY)).toHaveLength(1);
});

test("during a run an attached page offers Send, not Stop", async () => {
  addPage();
  const view = await mountWithIntl(
    createElement(Composer, {
      onStopStreaming: () => undefined,
      webPagesKey: KEY,
    }),
  );
  expect(slot(view.container).getAttribute("aria-label")).toBe("Submit");
});

test("a removed page leaves nothing to send", async () => {
  addPage();
  const onSubmit = vi.fn();
  const view = await mountWithIntl(
    createElement(Composer, { onSubmit, webPagesKey: KEY }),
  );
  await click(removeButton(view.container));
  expect(getPendingWebPages(KEY)).toEqual([]);
  expect(view.container.textContent).not.toContain("Release notes");
  await click(slot(view.container));
  expect(onSubmit).not.toHaveBeenCalled();
});

test("saving as a source is offered only where it can be done", async () => {
  addPage();
  const without = await mountWithIntl(
    createElement(Composer, { webPagesKey: KEY }),
  );
  expect(without.container.textContent).not.toContain("Save as source");
  await unmountAll();
  const onSaveWebPage = vi.fn();
  const view = await mountWithIntl(
    createElement(Composer, { onSaveWebPage, webPagesKey: KEY }),
  );
  const save = [...view.container.querySelectorAll("button")].find(
    (button) => button.textContent === "Save as source",
  )!;
  await click(save);
  expect(onSaveWebPage).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Release notes" }),
  );
});
