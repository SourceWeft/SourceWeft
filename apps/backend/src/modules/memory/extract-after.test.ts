import { describe, expect, it } from "vitest";
import { bumpMemoryExtractAfter } from "./extract-after";

describe("bumpMemoryExtractAfter", () => {
  it("refuses to run without a filter", async () => {
    await expect(bumpMemoryExtractAfter({})).rejects.toThrow(/filter/);
  });
});
