// @vitest-environment jsdom

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, test } from "vitest";
import { HtmlPreview } from "../../../../../../../packages/builtin-tool-publish-artifact/src/ui/html-preview";
import { mount, unmountAll } from "@/test/react";

afterEach(async () => {
  await unmountAll();
  document.body.innerHTML = "";
  // Leaving the frameless view goes back in history, which lands a task later.
  await new Promise((done) => setTimeout(done, 50));
});

const preview = (toolbar?: HTMLElement | null) => (
  <HtmlPreview
    fileUrl="/inline?v=1"
    downloadUrl={null}
    title="Game"
    toolbar={toolbar}
  />
);

const byLabel = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

const click = (label: string) =>
  act(async () => {
    byLabel(label)!.click();
  });

const immersive = () => document.querySelector("[data-artifact-immersive]");

test("a host toolbar slot takes the controls and no row is left above the page", async () => {
  const slot = document.body.appendChild(document.createElement("div"));
  const { container } = await mount(preview(slot));
  assert.ok(slot.querySelector('[aria-label="Frameless view"]'));
  assert.equal(container.querySelector('[aria-label="Frameless view"]'), null);
  assert.equal(container.querySelector('[aria-label="Document view"]'), null);
});

test("frameless view keeps the same frame and leaves through its handle", async () => {
  const { container } = await mount(preview());
  const frame = container.querySelector("iframe");
  assert.equal(immersive(), null);

  await click("Frameless view");
  assert.ok(immersive()?.contains(frame));
  assert.equal(container.querySelector("iframe"), frame);

  await click("Exit frameless view");
  assert.equal(immersive(), null);
  assert.equal(container.querySelector("iframe"), frame);
});

test("Escape leaves the frameless view before any host sees it", async () => {
  let hostSaw = 0;
  const host = () => (hostSaw += 1);
  document.addEventListener("keydown", host);
  await mount(preview());
  await click("Frameless view");
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  assert.equal(immersive(), null);
  assert.equal(hostSaw, 0);
  document.removeEventListener("keydown", host);
});

test("the back gesture leaves the frameless view and no history entry is left", async () => {
  window.history.replaceState({ router: 1 }, "");
  const { container } = await mount(preview());
  const frame = container.querySelector("iframe");

  await click("Frameless view");
  assert.equal(window.history.state.artifactImmersive, true);
  assert.equal(window.history.state.router, 1);
  await act(async () => {
    const popped = new Promise((done) =>
      window.addEventListener("popstate", done, { once: true }),
    );
    window.history.back();
    await popped;
  });
  assert.equal(immersive(), null);
  assert.equal(container.querySelector("iframe"), frame);

  // Leaving by the handle removes the entry the gesture would have used.
  await click("Frameless view");
  await act(async () => {
    const popped = new Promise((done) =>
      window.addEventListener("popstate", done, { once: true }),
    );
    byLabel("Exit frameless view")!.click();
    await popped;
  });
  assert.equal(window.history.state.artifactImmersive, undefined);
});
