import assert from "node:assert/strict";
import {
  MCP_UNAVAILABLE_METADATA_KEY,
  MCP_UNAVAILABLE_STEP_ID,
  readMcpUnavailableInstalls,
  readMcpUnavailableServers,
} from "@sourceweft/contracts";
import { test } from "vitest";
import { buildMcpUnavailableStep } from "./mcp-unavailable-step";

test("the recorded step names the servers the chat reads back", () => {
  const step = buildMcpUnavailableStep([
    { installId: "i1", name: "Search" },
    { installId: "i2", name: "Docs" },
  ]);

  assert.equal(step.status, "completed");
  assert.deepEqual(readMcpUnavailableServers([step]), ["Search", "Docs"]);
  assert.deepEqual(readMcpUnavailableInstalls([step]), [
    { installId: "i1", name: "Search" },
    { installId: "i2", name: "Docs" },
  ]);
});

test("a step recorded before install ids existed still yields its names", () => {
  const step = {
    id: MCP_UNAVAILABLE_STEP_ID,
    metadata: { [MCP_UNAVAILABLE_METADATA_KEY]: ["Search"] },
  };
  assert.deepEqual(readMcpUnavailableInstalls([step]), [{ name: "Search" }]);
});

test("a turn without the step has no unavailable servers", () => {
  assert.deepEqual(readMcpUnavailableServers(undefined), []);
  assert.deepEqual(readMcpUnavailableServers([{ id: "other" }]), []);
  assert.deepEqual(readMcpUnavailableInstalls(undefined), []);
});
