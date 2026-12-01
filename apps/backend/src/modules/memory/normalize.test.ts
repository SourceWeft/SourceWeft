import { expect, test } from "vitest";
import { normalizeMemoryContent } from "./normalize";

test("NFKC folds compatibility forms", () => {
  expect(normalizeMemoryContent("ＨＥＬＬＯ　１２３")).toBe("hello 123");
});

test("case, whitespace runs and trailing punctuation are dropped", () => {
  expect(normalizeMemoryContent("  Likes   Tea!!!  ")).toBe("likes tea");
  expect(normalizeMemoryContent("Prefers metric units.")).toBe(
    "prefers metric units",
  );
  expect(normalizeMemoryContent("Works at\tACME\nInc")).toBe(
    "works at acme inc",
  );
});

test("inputs that differ only in form share one normalized key", () => {
  expect(normalizeMemoryContent("Likes tea.")).toBe(
    normalizeMemoryContent("likes  TEA"),
  );
});

test("normalization is idempotent", () => {
  const once = normalizeMemoryContent("Remember:  Buy MILK, eggs...");
  expect(normalizeMemoryContent(once)).toBe(once);
});

test("leading punctuation and interior content are preserved", () => {
  expect(normalizeMemoryContent("#1 goal: ship memory")).toBe(
    "#1 goal: ship memory",
  );
});
