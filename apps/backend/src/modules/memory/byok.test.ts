import { expect, test } from "vitest";
import { nextFromByok } from "./byok";

test("the BYOK flag only ever rises", () => {
  // A BYOK write raises a non-BYOK memory.
  expect(nextFromByok(false, true)).toBe(true);
  // A non-BYOK write never clears a BYOK memory.
  expect(nextFromByok(true, false)).toBe(true);
  // Absent provenance leaves the stored flag as it was.
  expect(nextFromByok(true, undefined)).toBe(true);
  expect(nextFromByok(false, undefined)).toBe(false);
  // Unchanged when neither side is BYOK.
  expect(nextFromByok(false, false)).toBe(false);
  expect(nextFromByok(true, true)).toBe(true);
});
