import assert from "node:assert/strict";
import { readMcpUnavailableServers } from "@sourceweft/contracts";
import { test } from "vitest";
import { buildMcpUnavailableStep } from "./mcp-unavailable-step";

test("the recorded step names the servers the chat reads back", () => {
  const step = buildMcpUnavailableStep([{ name: "Search" }, { name: "Docs" }]);

  assert.equal(step.status, "completed");
  assert.deepEqual(readMcpUnavailableServers([step]), ["Search", "Docs"]);
});

test("a turn without the step has no unavailable servers", () => {
  assert.deepEqual(readMcpUnavailableServers(undefined), []);
  assert.deepEqual(readMcpUnavailableServers([{ id: "other" }]), []);
});
