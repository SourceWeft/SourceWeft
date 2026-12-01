import { MEMORY_LIMITS } from "@sourceweft/contracts/memory";
import { expect, test } from "vitest";
import {
  evaluateMemoryLimit,
  exceedsMemoryContentMax,
  memoryContentLength,
} from "./limits";

test("content length counts code points, not UTF-16 units", () => {
  expect(memoryContentLength("abc")).toBe(3);
  // A single astral code point (emoji) counts once.
  expect(memoryContentLength("a\u{1F600}b")).toBe(3);
});

test("the per-item cap is the contract's contentMaxChars", () => {
  expect(
    exceedsMemoryContentMax("x".repeat(MEMORY_LIMITS.contentMaxChars)),
  ).toBe(false);
  expect(
    exceedsMemoryContentMax("x".repeat(MEMORY_LIMITS.contentMaxChars + 1)),
  ).toBe(true);
});

test("a scope at its item count has no room for another", () => {
  const atItemLimit = Array.from(
    { length: MEMORY_LIMITS.user.maxItems },
    () => 1,
  );
  expect(
    evaluateMemoryLimit({
      scope: "user",
      existingLengths: atItemLimit,
      newLength: 1,
    }),
  ).toEqual({ ok: false, code: "LIMIT" });
  expect(
    evaluateMemoryLimit({
      scope: "user",
      existingLengths: atItemLimit.slice(1),
      newLength: 1,
    }),
  ).toEqual({ ok: true });
});

test("the total-character cap is enforced independently of the item count", () => {
  // Three 500-char items sit exactly on the 1500 user total.
  const existing = [500, 500, 500];
  expect(
    evaluateMemoryLimit({
      scope: "user",
      existingLengths: existing,
      newLength: 1,
    }),
  ).toEqual({ ok: false, code: "LIMIT" });
  // Replacing one of them (excluded from the list) leaves room again.
  expect(
    evaluateMemoryLimit({
      scope: "user",
      existingLengths: [500, 500],
      newLength: 500,
    }),
  ).toEqual({ ok: true });
});

test("workspace limits are larger than user limits", () => {
  const existing = Array.from({ length: 21 }, () => 1);
  expect(
    evaluateMemoryLimit({
      scope: "workspace",
      existingLengths: existing,
      newLength: 1,
    }),
  ).toEqual({ ok: true });
  expect(
    evaluateMemoryLimit({
      scope: "user",
      existingLengths: existing,
      newLength: 1,
    }),
  ).toEqual({ ok: false, code: "LIMIT" });
});
