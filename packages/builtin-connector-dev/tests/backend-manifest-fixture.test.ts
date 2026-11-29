import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toBackendDevAccountManifest, toBackendDevManifest } from "../src";

/**
 * `apps/backend` must not import this package, so its seam test
 * (`service.dev-seams.test.ts`) loads the two backend manifests from a JSON
 * fixture instead. This test keeps that fixture identical to what the real
 * manifest functions produce, so the seam test cannot drift from the shipped
 * `configSchema`, `selection`, `auth` and `sync`. To regenerate it after an
 * intended manifest change, write
 * `{ dev: toBackendDevManifest(), dev_account: toBackendDevAccountManifest() }`
 * as JSON to the path below.
 */
const fixtureUrl = new URL(
  "../../../apps/backend/src/modules/connectors/test-fixtures/dev-manifests.json",
  import.meta.url,
);

function loadFixture(): { dev: unknown; dev_account: unknown } {
  return JSON.parse(readFileSync(fixtureUrl, "utf8"));
}

test("the backend seam fixture equals toBackendDevManifest()", () => {
  assert.deepEqual(loadFixture().dev, toBackendDevManifest());
});

test("the backend seam fixture equals toBackendDevAccountManifest()", () => {
  assert.deepEqual(loadFixture().dev_account, toBackendDevAccountManifest());
});

test("the backend seam fixture holds exactly the two DEV manifests", () => {
  assert.deepEqual(Object.keys(loadFixture()).sort(), ["dev", "dev_account"]);
});
