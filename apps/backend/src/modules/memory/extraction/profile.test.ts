import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { resolveMemoryProfile } from "./profile";
import type { RuntimeModelGatewayProfile } from "../../../shared/model-gateway";

function memoryProfile(): RuntimeModelGatewayProfile {
  return {
    id: "profile_1",
    kind: "chat",
    gatewayConfigId: "gw_1",
    profileAlias: "memory-default",
    modelAlias: "memory-default",
    requestedDimensions: null,
    vectorStrategy: "auto",
    isDefault: false,
    isActive: true,
    configJson: {},
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

test("returns null when the deployment ships no memory-default profile", async () => {
  const isAliasGlobalReady = vi.fn();
  const result = await resolveMemoryProfile({
    resolveProfile: async () => null,
    isAliasGlobalReady,
  });
  assert.equal(result, null);
  // Readiness is never consulted once the profile is absent.
  assert.equal(isAliasGlobalReady.mock.calls.length, 0);
});

test("returns null when the profile exists but no target provider is globalReady", async () => {
  const profile = memoryProfile();
  const result = await resolveMemoryProfile({
    resolveProfile: async () => profile,
    isAliasGlobalReady: async () => false,
  });
  assert.equal(result, null);
});

test("returns the profile when it exists and a target provider is globalReady", async () => {
  const profile = memoryProfile();
  const isAliasGlobalReady = vi.fn(async () => true);
  const result = await resolveMemoryProfile({
    resolveProfile: async () => profile,
    isAliasGlobalReady,
  });
  assert.equal(result, profile);
  // Readiness is checked against the profile's own alias.
  assert.deepEqual(isAliasGlobalReady.mock.calls[0], ["memory-default"]);
});
