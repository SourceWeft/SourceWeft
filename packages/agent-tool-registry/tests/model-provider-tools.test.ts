import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_TOOLS,
  agentToolNamesRequiringModelProvider,
} from "../src/registry";

/**
 * `agentToolNamesRequiringModelProvider` must return *every* tool that calls an
 * external model provider, identified generically by a declared
 * `requirements.modelKind` — not just the first image tool. Callers that must
 * treat provider-bound tools uniformly (the browser outward-data gate) rely on
 * completeness: a missed tts/vision tool would leak page-derived input to a
 * provider without the person's approval.
 */
test("returns exactly the tools with a declared model-provider requirement", () => {
  const expected = AGENT_TOOLS.filter(
    (tool) =>
      "requirements" in tool &&
      tool.requirements != null &&
      (tool.requirements as { modelKind?: unknown }).modelKind != null,
  ).map((tool) => tool.name);

  const actual = agentToolNamesRequiringModelProvider();

  assert.deepEqual([...actual].sort(), [...expected].sort());
  // More than one kind must be present — the point is it is not image-only.
  assert.ok(actual.length > 1);
  // Spot-check a non-image (tts/vision) tool is included.
  assert.ok(actual.includes("generate_video_narration"));
});
