import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_TOOLS,
  agentToolNamesMutatingMemory,
  agentToolNamesWritingWorkfiles,
} from "../src/registry";

/**
 * The browser-turn persistent-state gate (Issue #810, I2) relies on these two
 * derivations being complete and generic (declared domain / capability, never a
 * hard-coded name), so a new memory or workfile-writing tool is covered without
 * editing the gate — and the host never names a pluggable tool.
 */

test("agentToolNamesMutatingMemory returns exactly the memory-domain tools", () => {
  const expected = AGENT_TOOLS.filter((tool) => tool.domain === "memory").map(
    (tool) => tool.name,
  );
  const actual = agentToolNamesMutatingMemory();
  assert.deepEqual([...actual].sort(), [...expected].sort());
  assert.ok(actual.includes("memory_save"));
  assert.ok(actual.includes("memory_forget"));
});

test("agentToolNamesWritingWorkfiles returns exactly the workfile_write tools", () => {
  const expected = AGENT_TOOLS.filter((tool) =>
    (tool.capabilities as readonly string[]).includes("workfile_write"),
  ).map((tool) => tool.name);
  const actual = agentToolNamesWritingWorkfiles();
  assert.deepEqual([...actual].sort(), [...expected].sort());
  // The file writers and the artifact publisher declare workfile_write.
  assert.ok(actual.includes("write_file"));
  assert.ok(actual.includes("edit_file"));
  assert.ok(actual.includes("publish_artifact"));
  // A read-only tool is never a workfile writer.
  assert.ok(!actual.includes("read_file"));
});
