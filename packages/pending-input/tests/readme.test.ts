import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pendingInputNextTurnReasonSchema, pendingInputStatusSchema } from "@sourceweft/contracts/pending-input";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

test("the README names every status and every next-turn reason in the code", () => {
  for (const value of [...pendingInputStatusSchema.options, ...pendingInputNextTurnReasonSchema.options]) {
    assert.ok(readme.includes(`\`${value}\``), `missing ${value}`);
  }
});
test("the README has the agreed sections", () => {
  for (const heading of ["## Why", "## Design principles", "## Item lifecycle", "## Joining the current run",
    "## Draining the queue", "## Failure handling", "## Boundaries", "## Alternatives considered",
    "## Prior art", "## References", "## Development"]) {
    assert.ok(readme.includes(`\n${heading}\n`), `missing ${heading}`);
  }
});
test("the README keeps local-only and deployment details out", () => {
  for (const banned of [".docs/", "DeepInfra", "OpenRouter", "Coolify", "memory/"]) {
    assert.equal(readme.includes(banned), false, `contains ${banned}`);
  }
});
