import assert from "node:assert/strict";
import { test, vi } from "vitest";

vi.mock("@sourceweft/db", () => ({
  db: {},
  modelGatewayProfiles: {},
}));

import {
  applyResolvedThreadModelSettings,
  ensureProfileAliasExists,
  hasActiveProfileAlias,
  mergeThreadModelSettings,
  normalizeThreadModelSettings,
} from "./model-settings";
import { MEMORY_PROFILE_ALIAS } from "../../shared/model-gateway/memory-profile";

test("normalizeThreadModelSettings treats default aliases as inherited defaults", () => {
  assert.deepEqual(
    normalizeThreadModelSettings({
      llmProfileAlias: "chat-default",
      llmModelAlias: "chat-default",
      imageProfileAlias: "image-default",
      imageModelAlias: "image-default",
      visionProfileAlias: "vision-default",
      visionModelAlias: "vision-default",
    }),
    {
      llmProfileAlias: null,
      llmModelAlias: null,
      imageProfileAlias: null,
      imageModelAlias: null,
      visionProfileAlias: null,
      visionModelAlias: null,
    },
  );
});

test("applyResolvedThreadModelSettings persists normalized image profile overrides", () => {
  const persisted = applyResolvedThreadModelSettings(
    normalizeThreadModelSettings({
      llmProfileAlias: null,
      llmModelAlias: null,
      imageProfileAlias: null,
      imageModelAlias: null,
      visionProfileAlias: null,
      visionModelAlias: null,
    }),
    {
      image: {
        profileAlias: "global-openrouter-image-model",
        modelAlias: "openrouter/image-model",
      },
    },
  );

  assert.deepEqual(persisted, {
    llmProfileAlias: null,
    llmModelAlias: null,
    imageProfileAlias: "global-openrouter-image-model",
    imageModelAlias: "openrouter/image-model",
    visionProfileAlias: null,
    visionModelAlias: null,
  });
});

test("applyResolvedThreadModelSettings normalizes default aliases to inherited defaults", () => {
  const persisted = applyResolvedThreadModelSettings(
    normalizeThreadModelSettings({
      llmProfileAlias: "global-openrouter-chat-model",
      llmModelAlias: "openrouter/chat-model",
      imageProfileAlias: "global-openrouter-image-model",
      imageModelAlias: "openrouter/image-model",
      visionProfileAlias: "global-openrouter-vision-model",
      visionModelAlias: "openrouter/vision-model",
    }),
    {
      image: {
        profileAlias: "image-default",
        modelAlias: "image-default",
      },
      vision: {
        profileAlias: "vision-default",
        modelAlias: "vision-default",
      },
    },
  );

  assert.deepEqual(persisted, {
    llmProfileAlias: "global-openrouter-chat-model",
    llmModelAlias: "openrouter/chat-model",
    imageProfileAlias: null,
    imageModelAlias: null,
    visionProfileAlias: null,
    visionModelAlias: null,
  });
});

test("mergeThreadModelSettings clears explicit selections when patched with default aliases", () => {
  assert.deepEqual(
    mergeThreadModelSettings(
      normalizeThreadModelSettings({
        llmProfileAlias: "global-openrouter-chat-model",
        llmModelAlias: "openrouter/chat-model",
        imageProfileAlias: "global-openrouter-image-model",
        imageModelAlias: "openrouter/image-model",
        visionProfileAlias: "global-openrouter-vision-model",
        visionModelAlias: "openrouter/vision-model",
      }),
      {
        llmProfileAlias: "chat-default",
        imageProfileAlias: "image-default",
        visionProfileAlias: "vision-default",
      },
    ),
    {
      llmProfileAlias: null,
      llmModelAlias: null,
      imageProfileAlias: null,
      imageModelAlias: null,
      visionProfileAlias: null,
      visionModelAlias: null,
    },
  );
});

test("the reserved memory-default alias is never a usable thread profile", async () => {
  // Guarded before any DB access, so the mocked empty `db` is never touched.
  await assert.rejects(
    ensureProfileAliasExists({
      profileKind: "chat",
      profileAlias: MEMORY_PROFILE_ALIAS,
    }),
    (error: unknown) =>
      error instanceof Error &&
      (error as { code?: string }).code === "MODEL_PROFILE_ALIAS_INVALID",
  );
  assert.equal(
    await hasActiveProfileAlias({
      profileKind: "chat",
      profileAlias: MEMORY_PROFILE_ALIAS,
    }),
    false,
  );
});
