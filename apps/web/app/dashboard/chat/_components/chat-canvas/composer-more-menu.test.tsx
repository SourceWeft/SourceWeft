// @vitest-environment jsdom
import { createElement } from "react";
import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, test, vi } from "vitest";
import { click, mountWithIntl, unmountAll } from "@/test/react";
import { setCaptureHost } from "../../../../../lib/capture-host";
import { Composer } from "./composer";

afterEach(async () => {
  await unmountAll();
  setCaptureHost(null);
});

async function openMenu(container: HTMLElement) {
  const trigger = [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Add",
  );
  assert.ok(trigger, "the + button");
  await act(async () => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

const names = (items: HTMLElement[]) =>
  items.map((item) => item.textContent?.trim());

test("a narrow composer gathers the extra actions under one button", async () => {
  const request = vi.fn();
  setCaptureHost(request);
  const view = await mountWithIntl(
    createElement(Composer, { webPagesKey: "thread-1" }),
  );
  const items = await openMenu(view.container);
  assert.deepEqual(names(items), ["Add image", "Read page", "Screenshot"]);

  await click(items[1]!);
  assert.deepEqual(request.mock.calls, [["read"]]);
});

test("outside the extension the menu offers no capture", async () => {
  const view = await mountWithIntl(createElement(Composer, {}));
  assert.deepEqual(names(await openMenu(view.container)), ["Add image"]);
});

test("the separate buttons give way to the menu only when narrow", async () => {
  const view = await mountWithIntl(createElement(Composer, {}));
  const image = [...view.container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Add image",
  );
  assert.ok(image?.closest(".\\@max-\\[26rem\\]\\:hidden"));
});
