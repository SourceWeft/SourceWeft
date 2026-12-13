// @vitest-environment jsdom

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, test, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./artifact-share-lookup", () => ({
  loadArtifactShare: vi.fn(async () => null),
  forgetArtifactShare: vi.fn(),
}));
vi.mock("@sourceweft/preview/react", () => ({ Preview: () => null }));

import { flush, mountWithIntl, unmountAll } from "@/test/react";
import { SharedArtifactViewer } from "../../../../artifact/[token]/shared-artifact-viewer";
import type { ArtifactListItem } from "../sources-hub/types";
import { ArtifactPreviewPanel } from "./artifact-preview-panel";

afterEach(async () => {
  await unmountAll();
  document.body.innerHTML = "";
});

const payload = {
  schemaVersion: 1,
  fileName: "game.html",
  mimeType: "text/html",
  byteLength: 10,
  contentDigest: `sha256:${"a".repeat(64)}`,
  metadata: { schemaVersion: 1 },
  validation: { policyVersion: "html/1", checks: ["utf8"] },
  versionId: "version-1",
  versionFiles: [{ fileName: "game.html", role: "primary", url: "/game?v=1" }],
};

const artifact = {
  id: "artifact-1",
  workspaceId: "workspace-1",
  artifactType: "html",
  status: "ready",
  title: "Glow Snake",
  promptText: "make a snake game",
  payloadJson: payload,
  previewMetadataJson: {},
  errorMessage: null,
  createdAt: "2026-11-21T10:00:00.000Z",
  completedAt: null,
} as unknown as ArtifactListItem;

const byLabel = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

test("a whole page gets one header row, and Escape returns to it before closing", async () => {
  const onClose = vi.fn();
  const { container } = await mountWithIntl(
    <ArtifactPreviewPanel artifact={artifact} onClose={onClose} />,
  );
  await flush(3);
  const frame = container.querySelector("iframe");
  assert.ok(frame);
  assert.ok(byLabel("Frameless view"));
  assert.ok(byLabel("More actions"));
  // Status, dates and the prompt wait in the details drawer.
  assert.doesNotMatch(container.textContent ?? "", /make a snake game|ready/);

  await act(async () => byLabel("Frameless view")!.click());
  const escape = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
  await escape();
  assert.equal(onClose.mock.calls.length, 0);
  assert.equal(document.querySelector("[data-artifact-immersive]"), null);
  assert.equal(container.querySelector("iframe"), frame);

  await escape();
  assert.equal(onClose.mock.calls.length, 1);
});

async function openDetails() {
  await act(async () => {
    byLabel("More actions")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((element) => element.textContent?.trim() === "Details");
  assert.ok(item);
  await act(async () => item.click());
  await flush(3);
}

test("details open inside the panel, and Escape closes only them", async () => {
  const onClose = vi.fn();
  const { container } = await mountWithIntl(
    <ArtifactPreviewPanel artifact={artifact} onClose={onClose} />,
  );
  await flush(3);
  const frame = container.querySelector("iframe");
  await openDetails();

  // A drawer of the panel, not a sheet over the whole window.
  const drawer = container.querySelector('[role="dialog"]');
  assert.ok(drawer);
  assert.match(drawer.textContent ?? "", /make a snake game/);

  const escape = () =>
    act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
  await escape();
  assert.equal(onClose.mock.calls.length, 0);
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.equal(container.querySelector("iframe"), frame);

  await escape();
  assert.equal(onClose.mock.calls.length, 1);
});

test("the details drawer closes from its own button and from the backdrop", async () => {
  const { container } = await mountWithIntl(
    <ArtifactPreviewPanel artifact={artifact} onClose={vi.fn()} />,
  );
  await flush(3);

  for (const closer of ["button", "backdrop"]) {
    await openDetails();
    const target = container.querySelector<HTMLElement>(
      closer === "button"
        ? '[role="dialog"] button[aria-label="Close"]'
        : "[data-artifact-details-backdrop]",
    );
    assert.ok(target, closer);
    await act(async () => target.click());
    assert.equal(container.querySelector('[role="dialog"]'), null, closer);
  }
});

test("Escape closes a menu or dialog opened from the panel, not the panel", async () => {
  const onClose = vi.fn();
  await mountWithIntl(
    <ArtifactPreviewPanel
      artifact={artifact}
      onClose={onClose}
      workspaceId="workspace-1"
    />,
  );
  await flush(3);

  const layer = () =>
    document.querySelector(
      '[role="menu"], [role="dialog"], [role="alertdialog"]',
    );
  const openMenu = () =>
    act(async () => {
      byLabel("More actions")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
  const choose = async (label: string) => {
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((element) => element.textContent?.trim() === label);
    assert.ok(item, label);
    await act(async () => item.click());
    await flush(3);
  };

  for (const label of [null, "Share artifact", "Delete artifact"]) {
    await openMenu();
    if (label) await choose(label);
    assert.ok(layer(), String(label));
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await flush(3);
    assert.equal(onClose.mock.calls.length, 0, String(label));
    assert.equal(layer(), null, String(label));
  }
});

test("the share page keeps one row that says the page is user generated", async () => {
  const { container } = await mountWithIntl(
    <SharedArtifactViewer
      artifact={{
        token: "token",
        artifactType: "html",
        title: "Glow Snake",
        fileUrl: "/shared/raw",
        downloadUrl: null,
        inlinePreviewable: true,
        previewImageUrl: null,
        payload,
        description: null,
        viewCount: 3,
        noindex: false,
        createdAt: "2026-08-31T00:00:00.000Z",
      }}
    />,
  );
  await flush(3);
  const header = container.querySelector("header")!;
  assert.match(header.textContent ?? "", /User-generated, not verified/);
  assert.ok(header.querySelector('[aria-label="Frameless view"]'));
  assert.equal(container.querySelector("footer"), null);
});
