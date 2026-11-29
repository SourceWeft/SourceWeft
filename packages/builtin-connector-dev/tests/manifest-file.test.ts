import assert from "node:assert/strict";
import test from "node:test";
import {
  capabilityManifestSchema,
  connectorContributionSchema,
} from "@sourceweft/capability-contracts";
import { loadCapabilityManifestFixture } from "@sourceweft/capability-contracts/testing";
import { connectorManifestSchema } from "@sourceweft/contracts";
import {
  builtinDevConnectorCapabilityManifest,
  devAccountConnectorContribution,
  devConnectorContribution,
  toBackendDevAccountManifest,
  toBackendDevManifest,
} from "../src";

const root = new URL("../", import.meta.url);

test("JSON capability manifest matches the TypeScript export", async () => {
  const { raw } = await loadCapabilityManifestFixture(root);
  assert.deepEqual(raw, builtinDevConnectorCapabilityManifest);
  capabilityManifestSchema.parse(builtinDevConnectorCapabilityManifest);
});

test("the capability declares both DEV connectors under one identity", () => {
  const manifest = builtinDevConnectorCapabilityManifest;
  assert.equal(manifest.id, "sourceweft/dev");
  assert.equal(manifest.kind, "connector");
  assert.equal(manifest.version, "0.1.0");
  assert.deepEqual(
    manifest.connectors.map((c) => c.id),
    ["dev", "dev_account"],
  );
});

test("both contributions parse and share the sync and selection shape", () => {
  for (const [id, title, contribution] of [
    ["dev", "DEV Community", devConnectorContribution],
    ["dev_account", "DEV Community (account)", devAccountConnectorContribution],
  ] as const) {
    assert.equal(contribution.id, id);
    assert.equal(contribution.title, title);
    assert.equal(contribution.sync.supportsIncremental, false);
    assert.equal(contribution.sync.defaultFrequencyMinutes, 360);
    assert.equal(contribution.sync.minFrequencyMinutes, 60);
    assert.deepEqual(contribution.sync.resources, [
      {
        type: "dev_article",
        title: "Article",
        supportsDeleteDetection: true,
      },
    ]);
    assert.deepEqual(contribution.selection, {
      actions: {
        browse: `${id}.browse`,
        search: `${id}.search`,
        describe: `${id}.describe`,
      },
      kinds: ["user", "org", "article"],
      maxItems: 500,
    });
    assert.deepEqual(
      contribution.actions.map((a) => a.id),
      [`${id}.browse`, `${id}.search`, `${id}.describe`],
    );
    for (const action of contribution.actions) {
      assert.equal(action.visibility, "internal");
      assert.equal(action.risk, "low");
      assert.equal(action.requiresApproval, false);
      assert.deepEqual(action.capabilities, ["connector_read"]);
    }
    connectorContributionSchema.parse(contribution);
  }
});

test("the auth kinds differ: none for the public connector, api_key credential for the account one", () => {
  assert.deepEqual(devConnectorContribution.auth, { kind: "none" });
  assert.deepEqual(devAccountConnectorContribution.auth, {
    kind: "credential",
    scheme: "api_key",
  });
});

test("backend manifests carry the matching auth and selection specs", () => {
  const publicManifest = connectorManifestSchema.parse(toBackendDevManifest());
  assert.equal(publicManifest.type, "dev");
  assert.equal(publicManifest.displayName, "DEV Community");
  assert.deepEqual(publicManifest.auth, { kind: "none" });
  assert.equal(publicManifest.sync.resources[0]!.type, "dev_article");
  assert.deepEqual(
    publicManifest.actions.map((a) => a.type),
    ["dev.browse", "dev.search", "dev.describe"],
  );
  assert.equal(publicManifest.selection?.actions.search, "dev.search");
  assert.equal(publicManifest.selection?.maxItems, 500);

  const accountManifest = connectorManifestSchema.parse(
    toBackendDevAccountManifest(),
  );
  assert.equal(accountManifest.type, "dev_account");
  assert.equal(accountManifest.displayName, "DEV Community (account)");
  assert.deepEqual(accountManifest.auth, {
    kind: "credential",
    scheme: "api_key",
  });
  assert.deepEqual(
    accountManifest.actions.map((a) => a.type),
    ["dev_account.browse", "dev_account.search", "dev_account.describe"],
  );
  assert.equal(
    accountManifest.selection?.actions.describe,
    "dev_account.describe",
  );
});
