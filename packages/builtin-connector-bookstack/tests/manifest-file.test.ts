import assert from "node:assert/strict";
import test from "node:test";
import {
  capabilityManifestSchema,
  connectorContributionSchema,
} from "@sourceweft/capability-contracts";
import { loadCapabilityManifestFixture } from "@sourceweft/capability-contracts/testing";
import { connectorManifestSchema } from "@sourceweft/contracts";
import {
  bookstackConnectorContribution,
  builtinBookstackConnectorCapabilityManifest,
  toBackendBookstackManifest,
} from "../src";

const root = new URL("../", import.meta.url);

test("JSON capability manifest matches the TypeScript export", async () => {
  const { raw } = await loadCapabilityManifestFixture(root);
  assert.deepEqual(raw, builtinBookstackConnectorCapabilityManifest);
  capabilityManifestSchema.parse(builtinBookstackConnectorCapabilityManifest);
});

test("the capability declares one connector, bookstack, with the expected identity", () => {
  const manifest = builtinBookstackConnectorCapabilityManifest;
  assert.equal(manifest.id, "sourceweft/bookstack");
  assert.equal(manifest.kind, "connector");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.connectors.length, 1);
  assert.equal(manifest.connectors[0].id, "bookstack");
});

test("the contribution is an api_key credential connector with browse, search and describe", () => {
  const c = bookstackConnectorContribution;
  assert.equal(c.title, "BookStack");
  assert.deepEqual(c.auth, { kind: "credential", scheme: "api_key" });
  assert.equal(c.sync.supportsIncremental, false);
  assert.equal(c.sync.defaultFrequencyMinutes, 360);
  assert.equal(c.sync.minFrequencyMinutes, 60);
  assert.deepEqual(c.sync.resources, [
    {
      type: "bookstack_page",
      title: "Page",
      supportsDeleteDetection: true,
    },
  ]);
  assert.deepEqual(c.selection, {
    actions: {
      browse: "bookstack.browse",
      search: "bookstack.search",
      describe: "bookstack.describe",
    },
    kinds: ["book", "chapter", "page"],
    maxItems: 500,
  });
  assert.deepEqual(
    c.actions.map((a) => a.id),
    ["bookstack.browse", "bookstack.search", "bookstack.describe"],
  );
  for (const action of c.actions) {
    assert.equal(action.visibility, "internal");
    assert.equal(action.risk, "low");
    assert.equal(action.requiresApproval, false);
    assert.deepEqual(action.capabilities, ["connector_read"]);
  }
  connectorContributionSchema.parse(c);
});

test("backend manifest carries the api_key credential auth and the selection spec", () => {
  const manifest = connectorManifestSchema.parse(toBackendBookstackManifest());
  assert.equal(manifest.type, "bookstack");
  assert.equal(manifest.displayName, "BookStack");
  assert.deepEqual(manifest.auth, { kind: "credential", scheme: "api_key" });
  assert.equal(manifest.sync.resources[0]!.supportsDeleteDetection, true);
  assert.deepEqual(
    manifest.actions.map((a) => a.type),
    ["bookstack.browse", "bookstack.search", "bookstack.describe"],
  );
  assert.equal(manifest.selection?.actions.browse, "bookstack.browse");
  assert.equal(manifest.selection?.actions.search, "bookstack.search");
  assert.equal(manifest.selection?.actions.describe, "bookstack.describe");
  assert.equal(manifest.selection?.maxItems, 500);
});
