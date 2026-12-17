// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { afterEach, test, vi } from "vitest";
import { click, mountWithIntl, unmountAll } from "@/test/react";
import { Composer } from "./composer";
import { optionPanelsFitBeside } from "./composer-options-menu";
import type { ChatSkillItem } from "./types";

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

function skill(id: string, displayName: string): ChatSkillItem {
  return {
    id,
    catalogId: id,
    slug: id,
    name: id,
    displayName,
    description: displayName,
    sourceType: "builtin",
    version: "1.0.0",
    hasReadme: false,
    options: [
      {
        id: "quality",
        title: `${displayName} quality`,
        valueType: "string",
        target: { path: "config.quality" },
        values: [{ value: "auto", label: "Auto" }],
      },
    ],
  };
}

async function openOptions(viewportWidth: number) {
  // jsdom lays nothing out: the button's left edge is always 0.
  vi.stubGlobal("innerWidth", viewportWidth);
  const view = await mountWithIntl(
    createElement(Composer, {
      availableSkills: [skill("image", "Image"), skill("deck", "Deck")],
    }),
  );
  const trigger = [...view.container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Options",
  )!;
  await act(async () => {
    trigger.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
  });
}

const entry = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) =>
    item.textContent?.startsWith(name),
  )!;
const menu = () =>
  document.querySelector("[data-slot=dropdown-menu-content]")!.textContent!;
const submenu = () =>
  document.querySelector("[data-slot=dropdown-menu-sub-content]");

test("a panel fits when either side of the menu has room for it", () => {
  assert.equal(optionPanelsFitBeside(60, 410), false);
  assert.equal(optionPanelsFitBeside(60, 636), true);
  assert.equal(optionPanelsFitBeside(60, 635), false);
  // Beside an open sidebar, neither side may have room in a wider window.
  assert.equal(optionPanelsFitBeside(250, 800), false);
  assert.equal(optionPanelsFitBeside(350, 800), true);
  // The menu is moved left to stay in the window.
  assert.equal(optionPanelsFitBeside(500, 570), false);
});

test("in a narrow window the options open inside the menu, one entry at a time", async () => {
  await openOptions(410);
  await click(entry("Image"));
  assert.equal(submenu(), null);
  assert.equal(entry("Image").getAttribute("aria-expanded"), "true");
  assert.ok(menu().includes("Image quality"));

  await click(entry("Deck"));
  assert.ok(menu().includes("Deck quality"));
  assert.ok(!menu().includes("Image quality"));

  await click(entry("Deck"));
  assert.ok(!menu().includes("Deck quality"));
});

test("with room beside the menu the options open as a submenu", async () => {
  await openOptions(1024);
  await click(entry("Image"));
  assert.ok(submenu()?.textContent?.includes("Image quality"));
});
