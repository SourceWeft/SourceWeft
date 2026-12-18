import { expect, test } from "vitest";
import { promptTitle } from "./strings";

test("a title goes into a prompt on one line, at most 160 characters", () => {
  expect(promptTitle("  Q3\n  plan ")).toBe("Q3 plan");
  expect(promptTitle("x".repeat(200))).toBe("x".repeat(160));
  // A character made of two code units is not cut in half.
  expect(promptTitle(`${"x".repeat(159)}\u{1F600}`)).toBe("x".repeat(159));
});
