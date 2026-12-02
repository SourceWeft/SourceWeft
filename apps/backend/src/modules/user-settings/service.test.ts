import assert from "node:assert/strict";
import { test } from "vitest";
import { updateUserSettingsRequestSchema } from "@sourceweft/contracts";
import {
  DEFAULT_USER_SETTINGS,
  mergeUserSettings,
  normalizeUserSettings,
} from "./settings";
import { UserSettingsService } from "./service";

test("normalizeUserSettings applies defaults and drops unknown fields", () => {
  assert.deepEqual(
    normalizeUserSettings({
      appearance: { theme: "dark", density: "compact" },
      workspaceId: "workspace-1",
    }),
    {
      appearance: { theme: "dark", language: "system" },
      memory: DEFAULT_USER_SETTINGS.memory,
    },
  );
});

test("normalizeUserSettings ignores a legacy stored preview key", () => {
  // Rows written before Gmail opened to everyone still carry `preview` in the
  // jsonb; reads must drop it, with no migration.
  for (const preview of [{ gmail: true }, { gmail: false }, "malformed"]) {
    assert.deepEqual(
      normalizeUserSettings({
        appearance: { theme: "dark", language: "zh-TW" },
        preview,
      }),
      {
        appearance: { theme: "dark", language: "zh-TW" },
        memory: DEFAULT_USER_SETTINGS.memory,
      },
    );
  }
  assert.deepEqual(
    normalizeUserSettings({ preview: { gmail: true } }),
    DEFAULT_USER_SETTINGS,
  );
});

test("normalizeUserSettings falls back for invalid settings", () => {
  assert.deepEqual(
    normalizeUserSettings({
      appearance: { theme: "sepia" },
    }),
    DEFAULT_USER_SETTINGS,
  );
});

test("normalizeUserSettings rejects secret-like keys", () => {
  assert.deepEqual(
    normalizeUserSettings({
      appearance: { theme: "light" },
      apiKey: "sk-test",
    }),
    DEFAULT_USER_SETTINGS,
  );
});

test("normalizeUserSettings rejects oversized json", () => {
  assert.deepEqual(
    normalizeUserSettings({
      appearance: { theme: "dark" },
      notes: "x".repeat(20 * 1024),
    }),
    DEFAULT_USER_SETTINGS,
  );
});

test("mergeUserSettings keeps existing appearance fields", () => {
  assert.deepEqual(
    mergeUserSettings(
      {
        appearance: { theme: "light", language: "system" },
        memory: DEFAULT_USER_SETTINGS.memory,
      },
      { appearance: { theme: "dark" } },
    ),
    {
      appearance: { theme: "dark", language: "system" },
      memory: DEFAULT_USER_SETTINGS.memory,
    },
  );
});

test("updateUserSettingsRequestSchema rejects empty patches", () => {
  assert.equal(updateUserSettingsRequestSchema.safeParse({}).success, false);
  assert.equal(
    updateUserSettingsRequestSchema.safeParse({ appearance: {} }).success,
    false,
  );
  assert.equal(
    updateUserSettingsRequestSchema.safeParse({
      appearance: { theme: "system" },
    }).success,
    true,
  );
});

test("normalizeUserSettings handles a user with no stored settings", () => {
  // The read path for every user who has never saved settings: the query finds
  // no row, so `rows[0]?.settings` is undefined. `JSON.stringify(undefined)`
  // returns undefined rather than a string, which used to throw inside
  // `Buffer.byteLength` and 500 the whole settings endpoint.
  assert.deepEqual(normalizeUserSettings(undefined), DEFAULT_USER_SETTINGS);
  assert.deepEqual(normalizeUserSettings(null), DEFAULT_USER_SETTINGS);
});

test("normalizeUserSettings handles values with no JSON representation", () => {
  assert.deepEqual(
    normalizeUserSettings(() => {}),
    DEFAULT_USER_SETTINGS,
  );
  assert.deepEqual(normalizeUserSettings(Symbol("x")), DEFAULT_USER_SETTINGS);
});

test("normalizeUserSettings keeps the stored memory switches", () => {
  assert.deepEqual(
    normalizeUserSettings({
      appearance: { theme: "dark", language: "en" },
      memory: { enabled: false, autoExtract: false, extra: 1 },
    }),
    {
      appearance: { theme: "dark", language: "en" },
      memory: { enabled: false, autoExtract: false },
    },
  );
  assert.deepEqual(normalizeUserSettings({ memory: { enabled: false } }), {
    appearance: DEFAULT_USER_SETTINGS.appearance,
    memory: { enabled: false, autoExtract: true },
  });
});

test("normalizeUserSettings never turns memory back on because of other stored junk", () => {
  const off = { enabled: false, autoExtract: false };
  for (const stored of [
    { appearance: { theme: "sepia" }, memory: off },
    { apiKey: "sk-test", memory: off },
    { notes: "x".repeat(20 * 1024), memory: off },
  ]) {
    assert.deepEqual(normalizeUserSettings(stored), {
      appearance: DEFAULT_USER_SETTINGS.appearance,
      memory: off,
    });
  }
  assert.deepEqual(
    normalizeUserSettings({ memory: { enabled: false, autoExtract: "no" } })
      .memory,
    { enabled: false, autoExtract: true },
  );
});

test("mergeUserSettings merges memory without touching appearance", () => {
  const current = {
    appearance: { theme: "dark", language: "zh-CN" },
    memory: { enabled: false, autoExtract: true },
  } as const;
  assert.deepEqual(
    mergeUserSettings(current, { memory: { autoExtract: false } }),
    {
      appearance: current.appearance,
      memory: { enabled: false, autoExtract: false },
    },
  );
  assert.deepEqual(
    mergeUserSettings(current, { appearance: { theme: "light" } }),
    {
      appearance: { theme: "light", language: "zh-CN" },
      memory: current.memory,
    },
  );
});

function fakeSettingsService(stored: unknown, after: unknown) {
  const bumps: Array<{ userId?: string }> = [];
  const repository = {
    findByUserId: async () => stored,
    patchAppearance: async () => after,
  };
  return {
    bumps,
    service: new UserSettingsService(
      repository as never,
      (async (where: { userId?: string }) => {
        bumps.push(where);
      }) as never,
    ),
  };
}

test("turning memory on from off moves the extraction floor for the user", async () => {
  const { service, bumps } = fakeSettingsService(
    { memory: { enabled: false, autoExtract: true } },
    { memory: { enabled: true, autoExtract: true } },
  );
  await service.updateUserSettings({
    userId: "u1",
    patch: { memory: { enabled: true } },
  });
  assert.deepEqual(bumps, [{ userId: "u1" }]);
});

test("turning automatic extraction on from off moves the extraction floor", async () => {
  const { service, bumps } = fakeSettingsService(
    { memory: { enabled: true, autoExtract: false } },
    { memory: { enabled: true, autoExtract: true } },
  );
  await service.updateUserSettings({
    userId: "u1",
    patch: { memory: { autoExtract: true } },
  });
  assert.deepEqual(bumps, [{ userId: "u1" }]);
});

test("a switch that was already on, or goes off, does not move it", async () => {
  const already = fakeSettingsService(
    { memory: { enabled: true, autoExtract: true } },
    { memory: { enabled: true, autoExtract: true } },
  );
  await already.service.updateUserSettings({
    userId: "u1",
    patch: { memory: { enabled: true } },
  });
  const off = fakeSettingsService(
    { memory: { enabled: true, autoExtract: true } },
    { memory: { enabled: false, autoExtract: true } },
  );
  await off.service.updateUserSettings({
    userId: "u1",
    patch: { memory: { enabled: false } },
  });
  assert.deepEqual(already.bumps, []);
  assert.deepEqual(off.bumps, []);
});

test("an appearance-only patch never moves the extraction floor", async () => {
  const { service, bumps } = fakeSettingsService(
    { memory: { enabled: false, autoExtract: false } },
    { memory: { enabled: false, autoExtract: false } },
  );
  await service.updateUserSettings({
    userId: "u1",
    patch: { appearance: { theme: "dark" } },
  });
  assert.deepEqual(bumps, []);
});
