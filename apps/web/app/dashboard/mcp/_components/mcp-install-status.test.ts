import assert from "node:assert/strict";
import { test } from "vitest";
import { installStatusMeta } from "./mcp-install-status";

test("an active install whose last use failed is not shown as healthy", () => {
  assert.equal(
    installStatusMeta({ status: "active", lastError: "timed out" }).statusKey,
    "failing",
  );
  assert.equal(
    installStatusMeta({ status: "active", lastError: null }).statusKey,
    "active",
  );
  assert.equal(
    installStatusMeta({ status: "disabled", lastError: "x" }).statusKey,
    "disabled",
  );
});
