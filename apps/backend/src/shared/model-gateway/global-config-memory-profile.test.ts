import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "vitest";
import { loadGlobalModelGatewayConfig } from "./global-config";
import { MEMORY_PROFILE_ALIAS } from "./memory-profile";

/**
 * A config with a default chat profile plus a well-formed reserved
 * `memory-default` profile. Each test mutates `memoryProfile` (or moves it to
 * another profile kind) to exercise one validation rule.
 */
function baseConfig() {
  return {
    gateways: [
      {
        slug: "global",
        baseUrl: "https://example.test/v1",
        providerName: "global",
        providerKind: "openai-compatible",
        supports: ["chat", "embeddings"],
        isDefault: true,
        activation: { env: "SOURCEWEFT_TEST_GLOBAL_ENABLED", default: true },
      },
      {
        slug: "byok-only",
        baseUrl: "https://byok.test/v1",
        providerName: "byok-only",
        providerKind: "openai-compatible",
        supports: ["chat"],
        isBYOK: true,
        activation: { env: "SOURCEWEFT_TEST_BYOK_ENABLED", default: true },
      },
    ],
    chatProfiles: [
      {
        profileAlias: "chat-default",
        modelAlias: "chat-default",
        gatewaySlug: "global",
        providerName: "global",
        targetModel: "openai/gpt-5-mini",
        isDefault: true,
        isActive: true,
      },
      {
        profileAlias: MEMORY_PROFILE_ALIAS,
        modelAlias: MEMORY_PROFILE_ALIAS,
        gatewaySlug: "global",
        providerName: "global",
        targetModel: "openai/gpt-5-mini",
        pricing: { litellmKey: "openai/gpt-5-mini" },
        isDefault: false,
        isActive: true,
      },
    ] as Array<Record<string, unknown>>,
    embeddingProfiles: [
      {
        profileAlias: "embedding",
        modelAlias: "embedding",
        gatewaySlug: "global",
        providerName: "global",
        targetModel: "BAAI/bge-m3",
        isDefault: true,
        isActive: true,
      },
    ] as Array<Record<string, unknown>>,
  };
}

async function loadConfig(config: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "sourceweft-memory-profile-"));
  const configPath = join(dir, "model-gateway.global.json");
  await writeFile(configPath, JSON.stringify(config), "utf8");
  try {
    return await loadGlobalModelGatewayConfig(configPath);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

test("a well-formed reserved memory-default profile loads", async () => {
  const loaded = await loadConfig(baseConfig());
  const memory = loaded?.chatProfiles.find(
    (profile) => profile.profileAlias === MEMORY_PROFILE_ALIAS,
  );
  assert.equal(memory?.modelAlias, MEMORY_PROFILE_ALIAS);
  assert.equal(memory?.isDefault, false);
});

test("rejects memory-default declared as the default chat profile", async () => {
  const config = baseConfig();
  // Make it the only default so the single-default rule still passes and the
  // reserved-profile rule is what rejects.
  config.chatProfiles[0]!.isDefault = false;
  config.chatProfiles[1]!.isDefault = true;
  await assert.rejects(
    loadConfig(config),
    /'memory-default' must not be the default chat profile/,
  );
});

test("rejects a memory-default whose modelAlias differs from the alias", async () => {
  const config = baseConfig();
  config.chatProfiles[1]!.modelAlias = "something-else";
  await assert.rejects(
    loadConfig(config),
    /'memory-default' must set both profileAlias and modelAlias/,
  );
});

test("rejects the reserved alias declared as a non-chat profile", async () => {
  const config = baseConfig();
  // Remove the chat memory profile and declare the alias as an embedding one.
  config.chatProfiles.splice(1, 1);
  config.embeddingProfiles.push({
    profileAlias: MEMORY_PROFILE_ALIAS,
    modelAlias: MEMORY_PROFILE_ALIAS,
    gatewaySlug: "global",
    providerName: "global",
    targetModel: "BAAI/bge-m3",
    isDefault: false,
    isActive: true,
  });
  await assert.rejects(
    loadConfig(config),
    /reserves profile alias 'memory-default' for chat.*embedding profile/,
  );
});

test("rejects a memory-default routed to a BYOK gateway", async () => {
  const config = baseConfig();
  config.chatProfiles[1]!.gatewaySlug = "byok-only";
  config.chatProfiles[1]!.providerName = "byok-only";
  await assert.rejects(
    loadConfig(config),
    /'memory-default' must not route to a BYOK gateway/,
  );
});
