import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConnectorAdapter,
  ConnectorDiscoveryPage,
} from "@sourceweft/contracts";
import type { ConnectorPublicFetchScope } from "@sourceweft/contracts/capability-host-services";
import { createConnectorAdapters } from "../src/host-services";
import { MAX_ITEMS } from "../src/limits";
import {
  createFakeBookstack,
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
  sampleState,
} from "./helpers/fake-bookstack";

// Records every env name the capability reads, so a test can prove it consults
// exactly BOOKSTACK_CONNECTOR_ENABLED and nothing else.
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

// A credentialed fetch scope whose fetch fails if ever invoked: adapter
// construction and the activation checks must not perform a request.
function inertCredentialedFetch(): ConnectorPublicFetchScope {
  return {
    fetch: (() => {
      throw new Error("not called");
    }) as unknown as typeof fetch,
    close: async () => {},
  };
}

test("BookStack capability stays unregistered when the switch is unset, empty, false, or 0", async () => {
  const disabledCases: Record<string, string>[] = [
    {},
    { BOOKSTACK_CONNECTOR_ENABLED: "" },
    { BOOKSTACK_CONNECTOR_ENABLED: "false" },
    { BOOKSTACK_CONNECTOR_ENABLED: "0" },
    { BOOKSTACK_CONNECTOR_ENABLED: " FALSE " },
  ];
  for (const values of disabledCases) {
    const { reads, env } = environment(values);
    // No credentialedFetch is supplied: a disabled connector must not require one.
    const result = await createConnectorAdapters({ env });
    assert.equal(result.adapters.length, 0);
    assert.equal(result.agentToolDefs.length, 0);
    // The switch is the only env name a disabled capability reads.
    assert.deepEqual(reads, ["BOOKSTACK_CONNECTOR_ENABLED"]);
  }
});

test("a disabled BookStack capability never builds the credentialed fetch", async () => {
  const { env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: "0" });
  const result = await createConnectorAdapters({
    env,
    credentialedFetch: () => {
      throw new Error("credentialedFetch must not be built while disabled");
    },
  });
  assert.equal(result.adapters.length, 0);
  assert.equal(result.agentToolDefs.length, 0);
});

test("the switch registers one BookStack adapter when enabled and reads only the switch", async () => {
  for (const value of ["true", "1", "TRUE", " true "]) {
    const { reads, env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: value });
    const result = await createConnectorAdapters({
      env,
      credentialedFetch: inertCredentialedFetch,
    });
    assert.deepEqual(result.agentToolDefs, []);
    assert.equal(result.adapters.length, 1);
    const manifest = result.adapters[0]!.getManifest();
    assert.equal(manifest.type, "bookstack");
    assert.deepEqual(manifest.auth, { kind: "credential", scheme: "api_key" });
    assert.equal(result.adapters[0]!.capabilityId, "sourceweft/bookstack");
    // Only the one switch is read.
    assert.deepEqual(reads, ["BOOKSTACK_CONNECTOR_ENABLED"]);
  }
});

test("BookStack capability rejects a malformed activation value", () => {
  for (const value of ["yes", "no", "enabled", "2"]) {
    const { env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: value });
    assert.throws(
      () =>
        createConnectorAdapters({
          env,
          credentialedFetch: inertCredentialedFetch,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "BOOKSTACK_CONNECTOR_ENABLED must be true, false, 1, or 0",
        );
        return true;
      },
    );
  }
});

test("an enabled BookStack capability fails fast without a host-provided credentialed fetch", () => {
  const { env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: "true" });
  assert.throws(() => createConnectorAdapters({ env }), /credentialedFetch/);
});

test("registration never opens the host's credentialed scope", async () => {
  const { env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: "true" });
  let opened = 0;
  await createConnectorAdapters({
    env,
    credentialedFetch: () => {
      opened += 1;
      return inertCredentialedFetch();
    },
  });
  assert.equal(opened, 0);
});

// ---- the registered adapter is the real one

const TOKEN = JSON.stringify({
  username: DEFAULT_TOKEN_ID,
  secret: DEFAULT_TOKEN_SECRET,
});

async function registered(
  fake: ReturnType<typeof createFakeBookstack>,
  logger?: { warn(message: string, meta?: Record<string, unknown>): void },
) {
  const scopes = { opened: 0, closed: 0 };
  const { env } = environment({ BOOKSTACK_CONNECTOR_ENABLED: "true" });
  const result = await createConnectorAdapters({
    env,
    credentialedFetch: () => {
      scopes.opened += 1;
      return {
        fetch: fake.fetch,
        close: async () => {
          scopes.closed += 1;
        },
      };
    },
    logger,
  });
  return { adapter: result.adapters[0] as ConnectorAdapter, scopes };
}

test("the registered adapter serves readiness and actions through the host's scope", async () => {
  const fake = createFakeBookstack({
    siteBase: "https://docs.example",
    ...sampleState(),
  });
  const { adapter, scopes } = await registered(fake);
  const identity = adapter.credentialIdentity!(
    { siteUrl: "https://docs.example", items: [] },
    { username: DEFAULT_TOKEN_ID, secret: DEFAULT_TOKEN_SECRET },
  );
  assert.match(identity, /^[0-9a-f]{64}$/);
  const source = {
    teamId: "t",
    workspaceId: "w",
    connectorId: "c",
    connectorType: "bookstack",
    config: { siteUrl: "https://docs.example", items: [] },
    accessToken: TOKEN,
  };
  assert.deepEqual(await adapter.checkSyncReadiness!(source), { ready: true });
  const browse = await adapter.executeAction({
    ...source,
    actionType: "bookstack.browse",
    request: {},
    idempotencyKey: "k",
  });
  assert.equal((browse.result as { entries: unknown[] }).entries.length, 2);
  assert.deepEqual(scopes, { opened: 2, closed: 2 });
});

test("the host's logger reaches the adapter and only fixed text is logged", async (t) => {
  // More pages than one scan may index: the scan stops, warns and succeeds.
  const fake = createFakeBookstack({
    siteBase: "https://docs.example",
    books: [{ id: 1, name: "Big" }],
    chapters: [],
    pages: Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({
      id: i + 1,
      book_id: 1,
    })),
  });
  const logs: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const { adapter } = await registered(fake, {
    warn: (message, meta) => logs.push({ message, meta }),
  });
  // The registered adapter keeps the real 400 ms request gap and has no test
  // seam for it, so the timers and the clock are mocked and stepped instead of
  // waited for.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const pages: ConnectorDiscoveryPage[] = [];
  let finished = false;
  const run = (async () => {
    for await (const page of adapter.discoverPages!({
      teamId: "t",
      workspaceId: "w",
      connectorId: "c",
      connectorType: "bookstack",
      config: { siteUrl: "https://docs.example", items: [] },
      accessToken: TOKEN,
    })) {
      pages.push(page);
    }
    finished = true;
  })();
  while (!finished) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(400);
  }
  await run;
  assert.equal(pages[0]!.reconcileMissing, false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.message, "bookstack_scan_warning");
  assert.ok(!JSON.stringify(logs).includes(DEFAULT_TOKEN_SECRET));
  assert.ok(!JSON.stringify(logs).includes(DEFAULT_TOKEN_ID));
});
