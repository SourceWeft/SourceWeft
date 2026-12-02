import { describe, expect, it } from "vitest";
import {
  mergeLlmExecutionMode,
  readLlmExecutionMode,
  withLlmExecutionMode,
} from "./execution-mode";

describe("readLlmExecutionMode", () => {
  it("reads a recorded marker", () => {
    expect(readLlmExecutionMode({ llmExecutionMode: "GLOBAL" })).toBe("GLOBAL");
    expect(readLlmExecutionMode({ llmExecutionMode: "BYOK" })).toBe("BYOK");
  });

  it("treats a missing or unknown marker as BYOK", () => {
    expect(readLlmExecutionMode({})).toBe("BYOK");
    expect(readLlmExecutionMode(null)).toBe("BYOK");
    expect(readLlmExecutionMode(undefined)).toBe("BYOK");
    expect(readLlmExecutionMode("x")).toBe("BYOK");
    expect(readLlmExecutionMode({ llmExecutionMode: "global" })).toBe("BYOK");
  });
});

describe("mergeLlmExecutionMode", () => {
  it("records the turn's mode on a message without a marker", () => {
    expect(mergeLlmExecutionMode(undefined, "GLOBAL")).toBe("GLOBAL");
    expect(mergeLlmExecutionMode(undefined, "BYOK")).toBe("BYOK");
  });

  it("never goes from BYOK back to GLOBAL", () => {
    expect(mergeLlmExecutionMode("BYOK", "GLOBAL")).toBe("BYOK");
    expect(mergeLlmExecutionMode("GLOBAL", "BYOK")).toBe("BYOK");
    expect(mergeLlmExecutionMode("GLOBAL", "GLOBAL")).toBe("GLOBAL");
  });
});

describe("withLlmExecutionMode", () => {
  it("writes a GLOBAL marker for a GLOBAL turn", () => {
    expect(withLlmExecutionMode({ source: "api" }, "GLOBAL")).toEqual({
      source: "api",
      llmExecutionMode: "GLOBAL",
    });
  });

  it("writes a BYOK marker for a BYOK turn", () => {
    expect(withLlmExecutionMode({}, "BYOK").llmExecutionMode).toBe("BYOK");
  });

  it("keeps BYOK when a later regeneration runs GLOBAL", () => {
    const first = withLlmExecutionMode({ a: 1 }, "BYOK");
    expect(withLlmExecutionMode(first, "GLOBAL")).toEqual({
      a: 1,
      llmExecutionMode: "BYOK",
    });
  });

  it("upgrades a GLOBAL message to BYOK", () => {
    const first = withLlmExecutionMode({}, "GLOBAL");
    expect(withLlmExecutionMode(first, "BYOK").llmExecutionMode).toBe("BYOK");
  });

  it("does not mutate its input", () => {
    const input = { a: 1 };
    withLlmExecutionMode(input, "GLOBAL");
    expect(input).toEqual({ a: 1 });
  });

  it("treats an old unmarked message as BYOK when refreshed under GLOBAL", () => {
    // A historic message has no marker; consumers read it as BYOK, so a
    // refresh must not quietly relabel it GLOBAL.
    expect(
      withLlmExecutionMode({ a: 1 }, "GLOBAL", true).llmExecutionMode,
    ).toBe("BYOK");
  });
});
