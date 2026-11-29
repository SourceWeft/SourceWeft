import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { ConnectorRegistry } from "./registry";
import type { ConnectorAdapter, ConnectorManifest } from "./types";

/**
 * Seam check for the two DEV Community connectors on the generic platform:
 *
 * - `dev`: `none` auth with a declared selection. The adapter requires at
 *   least one item; the backend validator does not enforce `minItems`, so the
 *   backend itself accepts `items: []` and the adapter's readiness is the only
 *   gate (pinned below so the contract is documented).
 * - `dev_account`: `credential` (`api_key`) auth with a declared selection
 *   (article items only, zero allowed) and `includeUnpublished`. Created
 *   together with its credential `{ username, secret }`; the stored account
 *   identity is `sha256("dev\n" + lower(username))`, never derived from the
 *   secret.
 *
 * The backend never imports a capability package, so the manifests below are
 * LOCAL COPIES of what `toBackendDevManifest()` and
 * `toBackendDevAccountManifest()` produce (same `configSchema`, `selection`
 * and `auth`), and the adapters are SYNTHETIC doubles. The real
 * {@link ConnectorService} and {@link ConnectorSyncOrchestrator} run over an
 * in-memory repository, in the mock lane.
 */

const repo = vi.hoisted(() => ({
  // service
  createCredentialConnectorRecord: vi.fn(),
  createSourceConnectorRecord: vi.fn(),
  findOAuthAccountByProviderAccountInWorkspace: vi.fn(),
  findOAuthAccountRecord: vi.fn(),
  findSourceConnectorRecord: vi.fn(),
  findSourceConnectorRecordByName: vi.fn(),
  getConnectorScheduleStatus: vi.fn(),
  listSourceConnectorRecords: vi.fn(),
  listConnectorScheduleStatuses: vi.fn(),
  updateOAuthAccountCredentialRecord: vi.fn(),
  updateSourceConnectorRecord: vi.fn(),
  putConnectorSchedule: vi.fn(),
  archiveConnectorSources: vi.fn(),
  // orchestrator
  createSyncRunRecord: vi.fn(),
  createSyncRunRecordIfNoActiveRun: vi.fn(),
  attachScheduleOccurrenceRun: vi.fn(),
  completeScheduleOccurrence: vi.fn(),
  commitConnectorSyncPage: vi.fn(),
  archiveConnectorSourcesNotSeenInRun: vi.fn(),
  findSyncRunRecord: vi.fn(),
  getOrResetConnectorSyncState: vi.fn(),
  resetConnectorSyncState: vi.fn(),
  isConnectorScheduleEnabled: vi.fn(),
  skipScheduleOccurrenceByRunId: vi.fn(),
  tryAcquireConnectorSyncLock: vi.fn(),
  hardDeleteSourceConnectorRecord: vi.fn(),
  incrementSyncRunCounts: vi.fn(),
  listSyncRunRecords: vi.fn(),
  listWorkspaceSyncRunRecords: vi.fn(),
  markConnectorSyncBlockChecked: vi.fn(),
  markOAuthAccountReauthRequiredRecord: vi.fn(),
  touchConnectorAfterSync: vi.fn(),
  updateSyncRunRecord: vi.fn(),
}));

const secrets = vi.hoisted(() => ({
  requireConnectorWorkspace: vi.fn(),
  encryptTeamSecret: vi.fn(),
}));

vi.mock("./permissions", () => ({
  requireConnectorWorkspace: secrets.requireConnectorWorkspace,
}));
vi.mock("../../shared/team-secrets", () => ({
  encryptTeamSecret: secrets.encryptTeamSecret,
}));
vi.mock("./repository", () => repo);
vi.mock("../sources", () => ({
  SourceIndexingService: class {},
  createSourceRecord: vi.fn(),
  createSourceRevisionRecord: vi.fn(),
  estimateIngestionPages: vi.fn(() => null),
  findSourceRecordByConnectorExternalId: vi.fn(),
  updateSourceRecord: vi.fn(),
}));
vi.mock("../../billing-host/bindings", () => ({
  getBillingDeploymentCapabilities: () => ({ billing: { available: false } }),
}));
vi.mock("../workspace", () => ({
  workspaceService: { getOrganizationMembership: vi.fn() },
}));
vi.mock("./extracted-file", () => ({
  resolveExtractedFile: vi.fn(),
}));
vi.mock("./oauth-service", () => ({
  ConnectorOAuthService: class {},
}));
vi.mock("./ingestion-budget", () => ({
  IngestionPageBudget: class {
    async admit() {
      return { outcome: "admit" as const };
    }
    consumed() {}
  },
  isPagesLimitExceeded: () => false,
}));

import { ConnectorService } from "./service";
import { ConnectorSyncOrchestrator } from "./sync-orchestrator";

const DEV_TYPE = "dev";
const ACCOUNT_TYPE = "dev_account";
const USERNAME = "ben";
const SECRET = "dev-api-key-SHHH-7c1d9e44";
const ROTATED_SECRET = "dev-api-key-ROTATED-2b6f03a8";

const USER_ITEM = { id: "user:ben", kind: "user" };
const ORG_ITEM = { id: "org:acme", kind: "org" };
const ARTICLE_ITEM = { id: "article:101", kind: "article" };

// ---- Local copies of the package manifests ---------------------------------

const DEV_ID_PATTERN = "^((user|org):[a-z0-9_]{1,30}|article:[1-9][0-9]{0,9})$";
const DEV_CONTAINER_ID_PATTERN = "^(user|org):[a-z0-9_]{1,30}$";
const DEV_ARTICLE_ID_PATTERN = "^article:[1-9][0-9]{0,9}$";

const devItemsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 500,
  uniqueItems: true,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind"],
    properties: {
      id: { type: "string", pattern: DEV_ID_PATTERN },
      kind: { type: "string", enum: ["user", "org", "article"] },
    },
  },
};

const devAccountItemsSchema = {
  type: "array",
  default: [],
  maxItems: 500,
  uniqueItems: true,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind"],
    properties: {
      id: { type: "string", pattern: DEV_ARTICLE_ID_PATTERN },
      kind: { type: "string", enum: ["article"] },
    },
  },
};

function actionsFor(id: string) {
  const base = {
    capabilities: ["connector_read"],
    riskLevel: "low",
    requiresApproval: false,
    visibility: "internal",
  };
  return [
    {
      ...base,
      type: `${id}.browse`,
      displayName: "Browse DEV",
      description: "List the articles of a DEV user or organization.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          containerId: {
            type: ["string", "null"],
            pattern: DEV_CONTAINER_ID_PATTERN,
          },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      ...base,
      type: `${id}.search`,
      displayName: "Search DEV",
      description: "Search the articles of DEV.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 300 },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      ...base,
      type: `${id}.describe`,
      displayName: "Describe DEV items",
      description: "Describe the selected DEV items.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ids"],
        properties: {
          ids: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { type: "string", pattern: DEV_ID_PATTERN },
          },
        },
      },
    },
  ];
}

function selectionFor(id: string) {
  return {
    actions: {
      browse: `${id}.browse`,
      search: `${id}.search`,
      describe: `${id}.describe`,
    },
    kinds: ["user", "org", "article"],
    maxItems: 500,
  };
}

const syncFor = {
  supportsIncremental: false,
  defaultFrequencyMinutes: 360,
  minFrequencyMinutes: 60,
  resources: [
    {
      type: "dev_article",
      displayName: "Article",
      supportsDeleteDetection: true,
    },
  ],
};

const devManifest = {
  type: DEV_TYPE,
  displayName: "DEV Community",
  auth: { kind: "none" },
  sync: syncFor,
  actions: actionsFor(DEV_TYPE),
  configSchema: {
    type: "object",
    additionalProperties: false,
    required: ["items"],
    properties: { items: devItemsSchema },
  },
  selection: selectionFor(DEV_TYPE),
} as unknown as ConnectorManifest;

const accountManifest = {
  type: ACCOUNT_TYPE,
  displayName: "DEV Community (account)",
  auth: { kind: "credential", scheme: "api_key" },
  sync: syncFor,
  actions: actionsFor(ACCOUNT_TYPE),
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      items: devAccountItemsSchema,
      includeUnpublished: { type: "boolean", default: false },
    },
  },
  selection: selectionFor(ACCOUNT_TYPE),
} as unknown as ConnectorManifest;

// ---- Adapter doubles -------------------------------------------------------

/** Mirrors `devCredentialIdentity`: a hash of a fixed prefix and the
 * lower-cased username, never of the secret and never of the config. */
function identityOf(
  _config: Record<string, unknown>,
  credential: { username: string; secret: string },
) {
  return createHash("sha256")
    .update(`dev\n${credential.username.toLowerCase()}`)
    .digest("hex");
}

const credentialIdentity = vi.fn(identityOf);
const checkDevReadiness = vi.fn();
const checkAccountReadiness = vi.fn();

const devAdapter = {
  getManifest: () => devManifest,
  checkSyncReadiness: checkDevReadiness,
  async *discover() {},
  extract: async ({ item }: { item: unknown }) => ({ item }),
  executeAction: async () => ({ result: {} }),
} as unknown as ConnectorAdapter;

const accountAdapter = {
  getManifest: () => accountManifest,
  credentialIdentity,
  checkSyncReadiness: checkAccountReadiness,
  async *discover() {},
  extract: async ({ item }: { item: unknown }) => ({ item }),
  executeAction: async () => ({ result: {} }),
} as unknown as ConnectorAdapter;

const registry = new ConnectorRegistry([devAdapter, accountAdapter]);
const service = new ConnectorService(registry);

// ---- In-memory persistence -------------------------------------------------

const encrypt = (plain: string) =>
  `enc:${Buffer.from(plain).toString("base64")}`;
const decrypt = (stored: string) =>
  Buffer.from(stored.replace(/^enc:/, ""), "base64").toString("utf8");

type ConnectorRow = Record<string, unknown> & {
  id: string;
  configJson: Record<string, unknown>;
};

let accounts: Map<string, Record<string, unknown>>;
let connectors: Map<string, ConnectorRow>;
let sequence: number;

function connectorRow(
  id: string,
  connectorType: string,
  accountId: string | null,
  name: string,
  configJson: Record<string, unknown>,
): ConnectorRow {
  return {
    id,
    teamId: "team",
    workspaceId: "workspace",
    connectorType,
    name,
    configJson,
    oauthAccountId: accountId,
    status: "active",
    periodicIndexingEnabled: false,
    indexingFrequencyMinutes: null,
    lastIndexedAt: null,
    nextScheduledAt: null,
    lastError: null,
    syncBlock: null,
    createdBy: "user",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
}

function installRepository() {
  secrets.requireConnectorWorkspace.mockResolvedValue({
    workspace: { id: "workspace", organizationId: "team" },
  });
  secrets.encryptTeamSecret.mockImplementation(async (plain: string) =>
    encrypt(plain),
  );

  repo.findSourceConnectorRecordByName.mockResolvedValue(null);
  repo.listSourceConnectorRecords.mockImplementation(async () => [
    ...connectors.values(),
  ]);
  repo.listConnectorScheduleStatuses.mockResolvedValue(new Map());
  repo.getConnectorScheduleStatus.mockResolvedValue(null);
  repo.putConnectorSchedule.mockResolvedValue(undefined);
  repo.archiveConnectorSources.mockResolvedValue(undefined);

  repo.findOAuthAccountByProviderAccountInWorkspace.mockImplementation(
    async (input: { providerAccountId: string }) =>
      [...accounts.values()].find(
        (account) => account.providerAccountId === input.providerAccountId,
      ) ?? null,
  );
  repo.findOAuthAccountRecord.mockImplementation(
    async (input: { accountId: string }) =>
      accounts.get(input.accountId) ?? null,
  );
  repo.findSourceConnectorRecord.mockImplementation(
    async (input: { connectorId: string }) =>
      connectors.get(input.connectorId) ?? null,
  );
  repo.createSourceConnectorRecord.mockImplementation(
    async (input: {
      connectorType: string;
      name: string;
      configJson: Record<string, unknown>;
    }) => {
      sequence += 1;
      const row = connectorRow(
        `conn_${sequence}`,
        input.connectorType,
        null,
        input.name,
        input.configJson,
      );
      connectors.set(row.id, row);
      return row;
    },
  );
  repo.createCredentialConnectorRecord.mockImplementation(
    async (input: {
      connectorType: string;
      name: string;
      configJson: Record<string, unknown>;
      providerAccountId: string;
      displayName: string;
      accessTokenEncrypted: string;
    }) => {
      sequence += 1;
      const accountId = `acc_${sequence}`;
      accounts.set(accountId, {
        id: accountId,
        teamId: "team",
        workspaceId: "workspace",
        connectorType: input.connectorType,
        providerAccountId: input.providerAccountId,
        providerAccountEmail: null,
        displayName: input.displayName,
        scopes: [],
        status: "active",
        expiresAt: null,
        lastRefreshAt: null,
        lastError: null,
        accessTokenEncrypted: input.accessTokenEncrypted,
        refreshTokenEncrypted: null,
      });
      const connector = connectorRow(
        `conn_${sequence}`,
        input.connectorType,
        accountId,
        input.name,
        input.configJson,
      );
      connectors.set(connector.id, connector);
      return { connector, accountId };
    },
  );
  repo.updateOAuthAccountCredentialRecord.mockImplementation(
    async (input: {
      accountId: string;
      displayName: string;
      providerAccountId: string;
      accessTokenEncrypted: string;
    }) => {
      const account = accounts.get(input.accountId);
      if (!account) return null;
      Object.assign(account, {
        displayName: input.displayName,
        providerAccountId: input.providerAccountId,
        accessTokenEncrypted: input.accessTokenEncrypted,
        status: "active",
        lastError: null,
      });
      return account;
    },
  );
  repo.updateSourceConnectorRecord.mockImplementation(
    async (input: { connectorId: string } & Record<string, unknown>) => {
      const connector = connectors.get(input.connectorId);
      if (!connector) return null;
      const { connectorId: _id, teamId: _t, workspaceId: _w, ...patch } = input;
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) connector[key] = value;
      }
      return connector;
    },
  );
  repo.markOAuthAccountReauthRequiredRecord.mockImplementation(
    async (input: { accountId: string; lastError: string }) => {
      const account = accounts.get(input.accountId);
      if (!account || account.status !== "active") return false;
      account.status = "reauth_required";
      account.lastError = input.lastError;
      return true;
    },
  );
  repo.createSyncRunRecord.mockResolvedValue({ id: "run-skipped" });
  repo.updateSyncRunRecord.mockResolvedValue({ id: "run-1" });
  repo.createSyncRunRecordIfNoActiveRun.mockResolvedValue({
    run: { id: "run-queued" },
    existing: false,
  });
  repo.touchConnectorAfterSync.mockResolvedValue(undefined);
  repo.completeScheduleOccurrence.mockResolvedValue(undefined);
}

function orchestrator() {
  return new ConnectorSyncOrchestrator(
    {} as never,
    registry as never,
    {
      getRuntimeToken: vi.fn(async (input: { accountId: string | null }) => {
        const account = input.accountId ? accounts.get(input.accountId) : null;
        assert.ok(account, "the connector's account must exist");
        return decrypt(String(account.accessTokenEncrypted));
      }),
    } as never,
    async () => "billing-user",
  );
}

function scheduledRun(
  enqueue = vi.fn(async (): Promise<{ id?: string | number } | null> => null),
) {
  return {
    enqueue,
    result: orchestrator().enqueueScheduledRun({
      teamId: "team",
      workspaceId: "workspace",
      connectorId: "conn_1",
      userId: "system",
      enqueue,
    }),
  };
}

function createDev(configJson: Record<string, unknown>, name = "DEV") {
  return service.createConnector({
    workspaceId: "workspace",
    userId: "user",
    connectorType: DEV_TYPE,
    name,
    configJson,
  });
}

function createAccount(
  configJson: Record<string, unknown>,
  overrides: Partial<Parameters<ConnectorService["createConnector"]>[0]> = {},
) {
  return service.createConnector({
    workspaceId: "workspace",
    userId: "user",
    connectorType: ACCOUNT_TYPE,
    name: "DEV (account)",
    configJson,
    credential: { username: USERNAME, secret: SECRET },
    ...overrides,
  });
}

function patch(connectorId: string, configJson: Record<string, unknown>) {
  return service.updateConnector({
    workspaceId: "workspace",
    userId: "user",
    connectorId,
    configJson,
  });
}

function rotate(
  credential = { username: USERNAME, secret: ROTATED_SECRET },
  connectorId = "conn_1",
) {
  return service.rotateConnectorCredential({
    workspaceId: "workspace",
    userId: "user",
    connectorId,
    credential,
  });
}

async function rejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as {
      statusCode?: number;
      code?: string;
      message: string;
      details?: Record<string, unknown>;
    };
  }
  throw new Error("expected the promise to reject");
}

beforeEach(() => {
  vi.clearAllMocks();
  accounts = new Map();
  connectors = new Map();
  sequence = 0;
  installRepository();
  checkDevReadiness.mockResolvedValue({ ready: true });
  checkAccountReadiness.mockResolvedValue({ ready: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---- (1) dev: none auth, non-empty selection, no credential -----------------

describe("the public DEV connector (none auth)", () => {
  test("is created with a selection and no credential, ready, and the readiness check ran with that config and no token", async () => {
    const config = { items: [USER_ITEM, ORG_ITEM, ARTICLE_ITEM] };

    const created = await createDev(config);

    assert.deepEqual(created.connector.configJson, config);
    assert.equal(repo.createSourceConnectorRecord.mock.calls.length, 1);
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
    assert.ok(!created.connector.credentialConfigured);
    const readiness = checkDevReadiness.mock.calls[0]?.[0];
    assert.deepEqual(readiness.config, config);
    assert.equal(readiness.accessToken, "");
  });

  test("the readiness endpoint reports ready for a non-empty selection", async () => {
    const result = await service.checkConfigReadiness({
      workspaceId: "workspace",
      userId: "user",
      connectorType: DEV_TYPE,
      configJson: { items: [USER_ITEM] },
    });
    assert.deepEqual(result, { ready: true });
  });

  // The backend validator does not enforce `minItems`: the manifest declares
  // 1..500 items, but `items: []` passes it. The ADAPTER is the only gate (the
  // real adapter throws CONFIG_INVALID for an empty public selection). The
  // first test pins the backend half (an empty selection is not rejected by
  // the schema); the second pins that an adapter refusal reaches the caller
  // and persists nothing.
  test("backend contract: the schema validator does not reject items: [] (minItems is not enforced there)", async () => {
    const created = await createDev({ items: [] });

    assert.deepEqual(created.connector.configJson, { items: [] });
    assert.equal(repo.createSourceConnectorRecord.mock.calls.length, 1);
    assert.deepEqual(checkDevReadiness.mock.calls[0]?.[0].config, {
      items: [],
    });
  });

  test("backend contract: an adapter that refuses an empty selection fails the create and persists nothing", async () => {
    checkDevReadiness.mockRejectedValueOnce(
      Object.assign(new Error("DEV config invalid"), {
        statusCode: 400,
        code: "DEV_CONFIG_INVALID",
      }),
    );

    const error = await rejection(createDev({ items: [] }));

    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "DEV_CONFIG_INVALID");
    assert.equal(repo.createSourceConnectorRecord.mock.calls.length, 0);
    assert.equal(connectors.size, 0);
  });

  test("the schema rejects a missing items key, a malformed item, a duplicate and a stray key", async () => {
    const bad: Array<Record<string, unknown>> = [
      {},
      { items: [{ id: "user:Ben", kind: "user" }] },
      { items: [{ id: "article:0", kind: "article" }] },
      { items: [{ id: "tag:x", kind: "tag" }] },
      { items: [{ id: "user:ben" }] },
      { items: [USER_ITEM, { ...USER_ITEM }] },
      { items: [USER_ITEM], extra: true },
      { items: [USER_ITEM], includeUnpublished: true },
    ];
    for (const config of bad) {
      const error = await rejection(createDev(config));
      assert.equal(error.statusCode, 400, JSON.stringify(config));
      assert.equal(error.code, "CONNECTOR_SCHEMA_VALIDATION_FAILED");
    }
    assert.equal(repo.createSourceConnectorRecord.mock.calls.length, 0);
  });

  test("a scheduled sync of a ready selection is queued", async () => {
    await createDev({ items: [USER_ITEM] });
    repo.createSyncRunRecord.mockClear();

    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;

    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    assert.equal(repo.createSyncRunRecord.mock.calls.length, 0);
  });
});

// ---- (2) dev_account: credential auth, zero items --------------------------

describe("the account DEV connector (credential auth) with no selected articles", () => {
  test("is created with { username, secret } and an empty selection, saved and ready, and the readiness check saw the entered credential", async () => {
    const config = { items: [], includeUnpublished: false };

    const created = await createAccount(config);

    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 1);
    assert.deepEqual(created.connector.configJson, config);
    assert.equal(created.connector.credentialConfigured, true);
    assert.equal(created.connector.credentialDisplayName, USERNAME);
    assert.equal(
      checkAccountReadiness.mock.calls[0]?.[0].accessToken,
      JSON.stringify({ username: USERNAME, secret: SECRET }),
    );
    assert.deepEqual(checkAccountReadiness.mock.calls[0]?.[0].config, config);
  });

  test("is created with the config keys omitted as well", async () => {
    const created = await createAccount({});
    assert.deepEqual(created.connector.configJson, {});
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 1);
  });

  test("the stored credential carries both fields, encrypted, and the identity is derived from the username only", async () => {
    await createAccount({ items: [] });

    const persisted = repo.createCredentialConnectorRecord.mock.calls[0]?.[0];
    assert.equal(
      persisted.providerAccountId,
      createHash("sha256").update("dev\nben").digest("hex"),
    );
    assert.ok(!persisted.providerAccountId.includes(SECRET));
    assert.ok(!JSON.stringify(persisted.configJson).includes(SECRET));
    assert.ok(!String(persisted.accessTokenEncrypted).includes(SECRET));
    assert.deepEqual(JSON.parse(decrypt(persisted.accessTokenEncrypted)), {
      username: USERNAME,
      secret: SECRET,
    });
  });

  test("the credential reaches the adapter-facing readiness check of a scheduled run with both fields", async () => {
    await createAccount({ items: [] });
    checkAccountReadiness.mockClear();

    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;

    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    const readiness = checkAccountReadiness.mock.calls[0]?.[0];
    assert.deepEqual(readiness.config, { items: [] });
    assert.deepEqual(JSON.parse(readiness.accessToken), {
      username: USERNAME,
      secret: SECRET,
    });
  });

  test("requires a credential: creating it without one is refused", async () => {
    const error = await rejection(
      createAccount({ items: [] }, { credential: undefined }),
    );
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "CONNECTOR_CREDENTIAL_REQUIRED");
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
  });

  test("a second connector for the same username is a 409 whatever its case; another username is allowed", async () => {
    await createAccount({ items: [] }, { name: "First" });

    const same = await rejection(
      createAccount(
        { items: [ARTICLE_ITEM] },
        { name: "Second", credential: { username: "Ben", secret: SECRET } },
      ),
    );
    assert.equal(same.statusCode, 409);
    assert.equal(same.code, "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS");

    await createAccount(
      { items: [] },
      { name: "Third", credential: { username: "other", secret: SECRET } },
    );
    assert.equal(connectors.size, 2);
  });

  test("a PATCH of the selection alone keeps the account, the identity and the credential", async () => {
    await createAccount({ items: [] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;
    const next = { items: [ARTICLE_ITEM], includeUnpublished: false };

    const updated = await patch("conn_1", next);

    assert.deepEqual(updated.connector.configJson, next);
    assert.equal(updated.connector.credentialConfigured, true);
    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
  });
});

// ---- (3) credential identity and rotation -----------------------------------

describe("the account DEV connector identity", () => {
  test("rotating to a new secret for the same username keeps the identity and the readiness; the check is not re-run", async () => {
    await createAccount({ items: [ARTICLE_ITEM] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;
    checkAccountReadiness.mockClear();

    await rotate();

    const account = accounts.get("acc_1");
    assert.equal(account?.providerAccountId, identityBefore);
    assert.equal(account?.status, "active");
    assert.equal(
      decrypt(String(account?.accessTokenEncrypted)),
      JSON.stringify({ username: USERNAME, secret: ROTATED_SECRET }),
    );
    assert.equal(checkAccountReadiness.mock.calls.length, 0);

    // Still ready: a scheduled run is queued with the rotated credential.
    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    assert.deepEqual(
      JSON.parse(checkAccountReadiness.mock.calls[0]?.[0].accessToken),
      { username: USERNAME, secret: ROTATED_SECRET },
    );
  });

  test("rotating with the username in another case keeps the identity", async () => {
    await createAccount({ items: [] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;

    await rotate({ username: "BEN", secret: ROTATED_SECRET });

    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
  });

  test("rotating to a different username makes the identity differ", async () => {
    await createAccount({ items: [] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;

    await rotate({ username: "other", secret: ROTATED_SECRET });

    const account = accounts.get("acc_1");
    assert.notEqual(account?.providerAccountId, identityBefore);
    assert.equal(
      account?.providerAccountId,
      createHash("sha256").update("dev\nother").digest("hex"),
    );
  });

  test("the identity is sha256(dev, newline, lower(username)): it ignores the secret and the config and differs by username", () => {
    const base = identityOf({}, { username: USERNAME, secret: SECRET });
    assert.equal(base, createHash("sha256").update("dev\nben").digest("hex"));
    assert.equal(
      base,
      identityOf(
        { items: [ARTICLE_ITEM] },
        { username: USERNAME, secret: "x" },
      ),
    );
    assert.equal(base, identityOf({}, { username: "BEN", secret: SECRET }));
    assert.notEqual(
      base,
      identityOf({}, { username: "other", secret: SECRET }),
    );
  });
});

// ---- (4) dev_account config --------------------------------------------------

describe("the account DEV connector config", () => {
  test("accepts includeUnpublished as a boolean and article-only items, on create and PATCH", async () => {
    const created = await createAccount({
      items: [ARTICLE_ITEM, { id: "article:4294967295", kind: "article" }],
      includeUnpublished: true,
    });
    assert.equal(created.connector.configJson.includeUnpublished, true);
    assert.equal(
      checkAccountReadiness.mock.calls[0]?.[0].config.includeUnpublished,
      true,
    );

    const off = await patch("conn_1", {
      items: [ARTICLE_ITEM],
      includeUnpublished: false,
    });
    assert.equal(off.connector.configJson.includeUnpublished, false);
    assert.equal(
      connectors.get("conn_1")?.configJson.includeUnpublished,
      false,
    );
  });

  test("rejects a user: or org: item, on create and PATCH, persisting nothing", async () => {
    for (const item of [USER_ITEM, ORG_ITEM]) {
      const error = await rejection(createAccount({ items: [item] }));
      assert.equal(error.statusCode, 400, item.id);
      assert.equal(error.code, "CONNECTOR_SCHEMA_VALIDATION_FAILED");
    }
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);

    await createAccount({ items: [] });
    for (const item of [
      USER_ITEM,
      ORG_ITEM,
      { id: "user:ben", kind: "article" },
    ]) {
      const error = await rejection(patch("conn_1", { items: [item] }));
      assert.equal(error.statusCode, 400, item.id);
      assert.equal(error.code, "CONNECTOR_SCHEMA_VALIDATION_FAILED");
    }
    assert.equal(repo.updateSourceConnectorRecord.mock.calls.length, 0);
    assert.deepEqual(connectors.get("conn_1")?.configJson, { items: [] });
  });

  test("rejects a non-boolean includeUnpublished, a malformed article, a duplicate and a stray key", async () => {
    const bad: Array<Record<string, unknown>> = [
      { items: [], includeUnpublished: "yes" },
      { items: [], includeUnpublished: 1 },
      { items: [], includeUnpublished: null },
      { items: [{ id: "article:0", kind: "article" }] },
      { items: [{ id: "article:012", kind: "article" }] },
      { items: [ARTICLE_ITEM, { ...ARTICLE_ITEM }] },
      { items: [], extra: true },
    ];
    for (const config of bad) {
      const error = await rejection(createAccount(config));
      assert.equal(error.statusCode, 400, JSON.stringify(config));
      assert.equal(error.code, "CONNECTOR_SCHEMA_VALIDATION_FAILED");
    }
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
  });
});
