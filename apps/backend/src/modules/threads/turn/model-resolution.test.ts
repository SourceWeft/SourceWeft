import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  resolveActiveChatProfileByAlias,
  resolveActiveChatProfileByModelAlias,
  resolveThreadChatProfile,
} from "./model-resolution";
import { MEMORY_PROFILE_ALIAS } from "../../../shared/model-gateway/memory-profile";

const mocks = vi.hoisted(() => ({
  defaultProfile: vi.fn(),
  limit: vi.fn(),
}));

vi.mock("@sourceweft/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: () => ({
            limit: mocks.limit,
          }),
        }),
        where: () => ({
          limit: mocks.limit,
        }),
      }),
    }),
  },
  modelGatewayProfiles: {
    isActive: "isActive",
    kind: "kind",
    modelAlias: "modelAlias",
    profileAlias: "profileAlias",
  },
  modelGatewayProviderConfigs: {
    gatewayConfigId: "gatewayConfigId",
    providerKind: "providerKind",
  },
}));

vi.mock("../../../shared/model-gateway/index", () => ({
  requireDefaultModelGatewayProfile: mocks.defaultProfile,
}));

test("resolveThreadChatProfile falls back to active default for stale requested profile aliases", async () => {
  mocks.limit.mockResolvedValueOnce([]);
  mocks.defaultProfile.mockResolvedValueOnce({
    profileAlias: "chat-default-active",
    modelAlias: "openrouter/default-chat",
  });

  const profile = await resolveThreadChatProfile({
    requestedProfileAlias: "stale-chat-profile",
    threadModelSettings: {
      llmProfileAlias: "pinned-chat-profile",
      imageProfileAlias: null,
      visionProfileAlias: null,
      llmModelAlias: "openrouter/pinned-chat",
      imageModelAlias: null,
      visionModelAlias: null,
    },
  });

  assert.deepEqual(profile, {
    profileAlias: "chat-default-active",
    modelAlias: "openrouter/default-chat",
    persistedProfileAlias: "chat-default-active",
    persistedModelAlias: "openrouter/default-chat",
  });
});

test("a requested memory-default profile alias falls back to the active default", async () => {
  // The reserved alias is hidden, so it is treated like a stale profile: the
  // guard short-circuits before any DB lookup and the active default is used.
  mocks.defaultProfile.mockResolvedValueOnce({
    profileAlias: "chat-default-active",
    modelAlias: "openrouter/default-chat",
  });

  // The module-level `limit` mock accumulates across tests, so assert a delta.
  const before = mocks.limit.mock.calls.length;
  const profile = await resolveThreadChatProfile({
    requestedProfileAlias: MEMORY_PROFILE_ALIAS,
    threadModelSettings: {
      llmProfileAlias: MEMORY_PROFILE_ALIAS,
      imageProfileAlias: null,
      visionProfileAlias: null,
      llmModelAlias: MEMORY_PROFILE_ALIAS,
      imageModelAlias: null,
      visionModelAlias: null,
    },
  });

  assert.equal(profile.profileAlias, "chat-default-active");
  assert.equal(profile.modelAlias, "openrouter/default-chat");
  // The reserved alias never reached the profile lookup.
  assert.equal(mocks.limit.mock.calls.length, before);
});

test("resolveActiveChatProfileByAlias rejects the reserved memory-default alias", async () => {
  const before = mocks.limit.mock.calls.length;
  await assert.rejects(
    resolveActiveChatProfileByAlias(MEMORY_PROFILE_ALIAS),
    (error: unknown) =>
      error instanceof Error &&
      (error as { code?: string }).code === "MODEL_PROFILE_ALIAS_INVALID",
  );
  assert.equal(mocks.limit.mock.calls.length, before);
});

test("resolveActiveChatProfileByModelAlias rejects the reserved memory-default alias", async () => {
  const before = mocks.limit.mock.calls.length;
  await assert.rejects(
    resolveActiveChatProfileByModelAlias(MEMORY_PROFILE_ALIAS),
    (error: unknown) =>
      error instanceof Error &&
      (error as { code?: string }).code === "MODEL_ALIAS_INVALID",
  );
  assert.equal(mocks.limit.mock.calls.length, before);
});
