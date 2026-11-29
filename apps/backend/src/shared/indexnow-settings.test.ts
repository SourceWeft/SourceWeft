import { expect, test } from "vitest";
import { resolveIndexNowSettings } from "./indexnow-settings";

test("IndexNow is off by default, with or without a key", () => {
  expect(resolveIndexNowSettings({})).toEqual({ enabled: false, key: "" });
  expect(resolveIndexNowSettings({ INDEXNOW_KEY: "abcd1234" })).toEqual({
    enabled: false,
    key: "abcd1234",
  });
});

test("the switch accepts only true, false, 1 and 0", () => {
  for (const [value, enabled] of [
    ["true", true],
    [" TRUE ", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ] as const)
    expect(
      resolveIndexNowSettings({
        INDEXNOW_ENABLED: value,
        INDEXNOW_KEY: "abcd1234",
      }).enabled,
    ).toBe(enabled);
  for (const value of ["yes", "on", ""])
    expect(() =>
      resolveIndexNowSettings({
        INDEXNOW_ENABLED: value,
        INDEXNOW_KEY: "abcd1234",
      }),
    ).toThrow(/INDEXNOW_ENABLED must be one of/);
});

test("enabling without a key fails", () => {
  expect(() => resolveIndexNowSettings({ INDEXNOW_ENABLED: "true" })).toThrow(
    /INDEXNOW_KEY is not set/,
  );
  expect(() =>
    resolveIndexNowSettings({ INDEXNOW_ENABLED: "true", INDEXNOW_KEY: "  " }),
  ).toThrow(/INDEXNOW_KEY is not set/);
});

test("a malformed key fails even while the switch is off", () => {
  for (const key of ["short", "has space 123", "a".repeat(129), "bad_key_1"])
    expect(() => resolveIndexNowSettings({ INDEXNOW_KEY: key })).toThrow(
      /INDEXNOW_KEY must be 8 to 128/,
    );
  expect(resolveIndexNowSettings({ INDEXNOW_KEY: " abc-DEF-123 " }).key).toBe(
    "abc-DEF-123",
  );
});
