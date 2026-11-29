import assert from "node:assert/strict";
import test from "node:test";
import type { ConnectorPublicFetchScope } from "@sourceweft/contracts/capability-host-services";
import { createConnectorAdapters } from "../src/host-services";

// Records every env name the capability reads, so a test can prove it consults
// exactly DEV_CONNECTOR_ENABLED and nothing else.
function environment(values: Record<string, string> = {}) {
  const reads: string[] = [];
  return {
    reads,
    env: {
      baseUrl: "https://api.sourceweft.example",
      get(name: string): string | undefined {
        reads.push(name);
        return values[name];
      },
    },
  };
}

// A fetch scope that fails if ever invoked: adapter construction and the
// activation checks must not perform a request.
function inertFetch(): ConnectorPublicFetchScope {
  return {
    fetch: (() => {
      throw new Error("not called");
    }) as unknown as typeof fetch,
    close: async () => {},
  };
}

test("DEV capability stays unregistered when the switch is unset, empty, false, or 0", async () => {
  const disabledCases: Record<string, string>[] = [
    {},
    { DEV_CONNECTOR_ENABLED: "" },
    { DEV_CONNECTOR_ENABLED: "false" },
    { DEV_CONNECTOR_ENABLED: "0" },
    { DEV_CONNECTOR_ENABLED: " FALSE " },
  ];
  for (const values of disabledCases) {
    const { reads, env } = environment(values);
    // No fetch seam is supplied: a disabled connector must not require one.
    const result = await createConnectorAdapters({ env });
    assert.deepEqual(result, { adapters: [], agentToolDefs: [] });
    assert.deepEqual(reads, ["DEV_CONNECTOR_ENABLED"]);
  }
});

test("a disabled DEV capability never builds either fetch", async () => {
  const { env } = environment({ DEV_CONNECTOR_ENABLED: "0" });
  const result = await createConnectorAdapters({
    env,
    publicFetch: () => {
      throw new Error("publicFetch must not be built while disabled");
    },
    credentialedFetch: () => {
      throw new Error("credentialedFetch must not be built while disabled");
    },
  });
  assert.equal(result.adapters.length, 0);
});

test("the one switch registers both DEV adapters when enabled", async () => {
  for (const value of ["true", "1", "TRUE", " true "]) {
    const { reads, env } = environment({ DEV_CONNECTOR_ENABLED: value });
    const result = await createConnectorAdapters({
      env,
      publicFetch: inertFetch,
      credentialedFetch: inertFetch,
    });
    assert.deepEqual(result.agentToolDefs, []);
    assert.deepEqual(
      result.adapters.map((adapter) => adapter.getManifest().type),
      ["dev", "dev_account"],
    );
    assert.deepEqual(
      result.adapters.map((adapter) => adapter.getManifest().auth),
      [{ kind: "none" }, { kind: "credential", scheme: "api_key" }],
    );
    assert.deepEqual(
      result.adapters.map((adapter) => adapter.capabilityId),
      ["sourceweft/dev", "sourceweft/dev"],
    );
    assert.deepEqual(reads, ["DEV_CONNECTOR_ENABLED"]);
  }
});

test("DEV capability rejects a malformed activation value", () => {
  for (const value of ["yes", "no", "enabled", "2"]) {
    const { env } = environment({ DEV_CONNECTOR_ENABLED: value });
    assert.throws(
      () =>
        createConnectorAdapters({
          env,
          publicFetch: inertFetch,
          credentialedFetch: inertFetch,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "DEV_CONNECTOR_ENABLED must be true, false, 1, or 0",
        );
        return true;
      },
    );
  }
});

test("an enabled DEV capability fails fast without publicFetch", () => {
  const { env } = environment({ DEV_CONNECTOR_ENABLED: "true" });
  assert.throws(
    () => createConnectorAdapters({ env, credentialedFetch: inertFetch }),
    /publicFetch/,
  );
});

test("an enabled DEV capability fails fast without credentialedFetch", () => {
  const { env } = environment({ DEV_CONNECTOR_ENABLED: "true" });
  assert.throws(
    () => createConnectorAdapters({ env, publicFetch: inertFetch }),
    /credentialedFetch/,
  );
});

test("an enabled DEV capability with neither seam names the first missing one", () => {
  const { env } = environment({ DEV_CONNECTOR_ENABLED: "1" });
  assert.throws(() => createConnectorAdapters({ env }), /publicFetch/);
});
