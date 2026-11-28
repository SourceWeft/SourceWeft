import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connectorCredentialInputSchema } from "@sourceweft/contracts";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { ConnectorRegistry } from "./registry";
import type { ConnectorAdapter, ConnectorManifest } from "./types";

/**
 * Seam check for the BookStack connector on the generic platform: `credential`
 * auth with `scheme: "api_key"`, a declared selection, AND a member-supplied
 * username that carries the API token's id next to the secret.
 *
 * What this pins that Ghost's seam test does not: the create and rotate flows
 * accept a `{ username: <token id>, secret: <token secret> }` pair, store BOTH
 * in the encrypted account credential, show the token id (never the secret) as
 * the account's display name, and hand BOTH to the adapter (`accessToken` is the
 * JSON the adapter's `parseStoredCredential` reads back). The account identity
 * is `sha256("bookstack\n" + site base)`: neither token part is in it, so a
 * rotated token keeps the account and another site changes it.
 *
 * The backend never imports a capability package, so the manifest below is a
 * LOCAL COPY of what `toBackendBookstackManifest()` produces, and the adapter is
 * a SYNTHETIC double that follows the real contract shape: the identity comes
 * from the site base only, both token parts are required, and readiness is
 * decided by whether the site still accepts the stored pair. The real
 * {@link ConnectorService} and {@link ConnectorSyncOrchestrator} run over an
 * in-memory repository, in the mock lane (no database).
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

const TYPE = "bookstack";
const SITE = "https://wiki.example.com";
const SUBFOLDER_SITE = "https://wiki.example.com/docs";
const OTHER_SITE = "https://other.example.org";
const OTHER_ORIGIN = "https://evil.example.org";
// A BookStack API token: a 32-character id and a 32-character secret.
const TOKEN_ID = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY";
const TOKEN_SECRET = "zY8xW6vU4tS2rQ0pN8mL6kJ4hG2fE0dC";
const NEW_TOKEN_ID = "Qq1Ww2Ee3Rr4Tt5Yy6Uu7Ii8Oo9Pp0AaS";
const NEW_TOKEN_SECRET = "Ss1Dd2Ff3Gg4Hh5Jj6Kk7Ll8Zz9Xx0CcV";

const BOOK = { id: "book:3", kind: "book" };
const CHAPTER = { id: "chapter:12", kind: "chapter" };
const PAGE = { id: "page:204", kind: "page" };

// ---- Local copy of the package manifest ------------------------------------

const BOOKSTACK_SITE_URL_PATTERN =
  "^https://[A-Za-z0-9.-]{1,253}(/[A-Za-z0-9._~/-]{0,300})?$";
const BOOKSTACK_ID_PATTERN = "^(book|chapter|page):[1-9][0-9]{0,9}$";

const actionBase = {
  capabilities: ["connector_read"],
  riskLevel: "low",
  requiresApproval: false,
  visibility: "internal",
};

const bookstackManifest = {
  type: TYPE,
  displayName: "BookStack",
  auth: { kind: "credential", scheme: "api_key" },
  sync: {
    supportsIncremental: false,
    defaultFrequencyMinutes: 360,
    minFrequencyMinutes: 60,
    resources: [
      {
        type: "bookstack_page",
        displayName: "Page",
        supportsDeleteDetection: true,
      },
    ],
  },
  actions: [
    {
      ...actionBase,
      type: "bookstack.browse",
      displayName: "Browse BookStack",
      description: "List the books, chapters and pages of a BookStack site.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          containerId: {
            anyOf: [
              { type: "null" },
              {
                type: "string",
                pattern: "^(book|chapter):[1-9][0-9]{0,9}$",
              },
            ],
          },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      ...actionBase,
      type: "bookstack.search",
      displayName: "Search BookStack",
      description: "Search a BookStack site by name.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 200 },
          cursor: { type: "string", maxLength: 4096 },
        },
      },
    },
    {
      ...actionBase,
      type: "bookstack.describe",
      displayName: "Describe BookStack items",
      description: "Describe the selected BookStack items.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ids"],
        properties: {
          ids: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { type: "string", pattern: BOOKSTACK_ID_PATTERN },
          },
        },
      },
    },
  ],
  configSchema: {
    type: "object",
    additionalProperties: false,
    required: ["siteUrl"],
    properties: {
      siteUrl: { type: "string", pattern: BOOKSTACK_SITE_URL_PATTERN },
      items: {
        type: "array",
        default: [],
        maxItems: 500,
        uniqueItems: true,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "kind"],
          properties: {
            id: { type: "string", pattern: BOOKSTACK_ID_PATTERN },
            kind: { type: "string", enum: ["book", "chapter", "page"] },
          },
        },
      },
    },
  },
  selection: {
    actions: {
      browse: "bookstack.browse",
      search: "bookstack.search",
      describe: "bookstack.describe",
    },
    kinds: ["book", "chapter", "page"],
    maxItems: 500,
  },
} as unknown as ConnectorManifest;

// ---- Adapter double --------------------------------------------------------

type TokenPair = { username: string; secret: string };

/** What each site accepts: `siteBase -> token pairs it has issued`. */
let issued: Map<string, TokenPair[]>;

const siteBaseOf = (config: Record<string, unknown>) =>
  String(config.siteUrl).replace(/\/+$/, "");

/** Mirrors `bookstackCredentialIdentity`: a hash of the normalised site base
 * only (trailing slash trimmed), never of the token id or the secret; both
 * token parts must be present. */
function identityOf(
  config: Record<string, unknown>,
  credential: { username: string; secret: string },
) {
  if (!credential?.username || !credential?.secret) {
    throw new Error("BAD_CREDENTIALS");
  }
  return createHash("sha256")
    .update(`bookstack\n${siteBaseOf(config)}`)
    .digest("hex");
}

/** Mirrors the adapter's readiness: it parses the stored `{ username, secret }`
 * JSON (both required, nothing else) and asks the site whether it still accepts
 * the pair. */
async function readinessOf(source: {
  config: Record<string, unknown>;
  accessToken: string;
}) {
  const reauth = {
    ready: false,
    reason: "reauth_required",
    message: "Reconnect the connector.",
  };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(source.accessToken) as Record<string, unknown>;
  } catch {
    return reauth;
  }
  const keys = Object.keys(parsed).sort().join(",");
  if (
    keys !== "secret,username" ||
    typeof parsed.username !== "string" ||
    typeof parsed.secret !== "string"
  ) {
    return reauth;
  }
  const accepted = issued.get(siteBaseOf(source.config)) ?? [];
  const known = accepted.some(
    (pair) =>
      pair.username === parsed.username && pair.secret === parsed.secret,
  );
  return known ? { ready: true } : reauth;
}

const credentialIdentity = vi.fn(identityOf);
const checkReadiness = vi.fn(readinessOf);

const bookstackAdapter = {
  getManifest: () => bookstackManifest,
  credentialIdentity,
  checkSyncReadiness: checkReadiness,
  async *discover() {},
  extract: async ({ item }: { item: unknown }) => ({ item }),
  executeAction: async () => ({ result: {} }),
} as unknown as ConnectorAdapter;

const registry = new ConnectorRegistry([bookstackAdapter]);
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

function createBookstack(
  configJson: Record<string, unknown>,
  overrides: Partial<Parameters<ConnectorService["createConnector"]>[0]> = {},
) {
  return service.createConnector({
    workspaceId: "workspace",
    userId: "user",
    connectorType: TYPE,
    name: "BookStack wiki",
    configJson,
    credential: { username: TOKEN_ID, secret: TOKEN_SECRET },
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
  credential: TokenPair = { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET },
  connectorId = "conn_1",
) {
  return service.rotateConnectorCredential({
    workspaceId: "workspace",
    userId: "user",
    connectorId,
    credential,
  });
}

function storedCredential(accountId = "acc_1") {
  return JSON.parse(
    decrypt(String(accounts.get(accountId)?.accessTokenEncrypted)),
  ) as TokenPair;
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
  issued = new Map([
    [
      SITE,
      [
        { username: TOKEN_ID, secret: TOKEN_SECRET },
        { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET },
      ],
    ],
    [SUBFOLDER_SITE, [{ username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET }]],
    [OTHER_SITE, [{ username: TOKEN_ID, secret: TOKEN_SECRET }]],
  ]);
  installRepository();
  checkReadiness.mockImplementation(readinessOf);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---- (a) create: both token parts are stored and reach the adapter ---------

describe("the BookStack connector (api_key credential with a token id)", () => {
  test("the credential schema accepts a token id as the username next to the secret", () => {
    const parsed = connectorCredentialInputSchema.parse({
      username: TOKEN_ID,
      secret: TOKEN_SECRET,
    });
    assert.deepEqual(parsed, { username: TOKEN_ID, secret: TOKEN_SECRET });
    assert.equal(
      connectorCredentialInputSchema.safeParse({
        username: "",
        secret: TOKEN_SECRET,
      }).success,
      false,
    );
    assert.equal(
      connectorCredentialInputSchema.safeParse({
        username: TOKEN_ID,
        secret: "",
      }).success,
      false,
    );
  });

  test("create stores both parts encrypted, shows only the token id, and the readiness check saw both", async () => {
    const config = { siteUrl: SITE, items: [] };

    const created = await createBookstack(config);

    assert.deepEqual(created.connector.configJson, config);
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 1);
    assert.equal(repo.createSourceConnectorRecord.mock.calls.length, 0);
    assert.equal(created.connector.credentialConfigured, true);
    assert.equal(created.connector.credentialDisplayName, TOKEN_ID);
    assert.ok(!JSON.stringify(created).includes(TOKEN_SECRET));

    // The adapter was handed the identity inputs and the readiness source with
    // both the token id and the secret.
    assert.deepEqual(credentialIdentity.mock.calls[0]?.[1], {
      username: TOKEN_ID,
      secret: TOKEN_SECRET,
    });
    assert.equal(checkReadiness.mock.calls.length, 1);
    const readiness = checkReadiness.mock.calls[0]?.[0];
    assert.deepEqual(readiness?.config, config);
    assert.equal(
      readiness?.accessToken,
      JSON.stringify({ username: TOKEN_ID, secret: TOKEN_SECRET }),
    );

    // What is stored: the pair, encrypted, as the account's credential only.
    const persisted = repo.createCredentialConnectorRecord.mock.calls[0]?.[0];
    assert.equal(persisted.displayName, TOKEN_ID);
    assert.deepEqual(storedCredential(), {
      username: TOKEN_ID,
      secret: TOKEN_SECRET,
    });
    for (const part of [TOKEN_ID, TOKEN_SECRET]) {
      assert.ok(!persisted.accessTokenEncrypted.includes(part));
      assert.ok(!persisted.providerAccountId.includes(part));
      assert.ok(!JSON.stringify(persisted.configJson).includes(part));
    }
    assert.equal(
      persisted.providerAccountId,
      identityOf(config, storedCredential()),
    );
  });

  test("the stored credential reaches the adapter with both fields on the next sync", async () => {
    await createBookstack({ siteUrl: SITE, items: [BOOK, CHAPTER, PAGE] });
    checkReadiness.mockClear();

    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;

    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    const readiness = checkReadiness.mock.calls[0]?.[0];
    assert.equal(
      readiness?.accessToken,
      JSON.stringify({ username: TOKEN_ID, secret: TOKEN_SECRET }),
    );
    assert.deepEqual(readiness?.config, {
      siteUrl: SITE,
      items: [BOOK, CHAPTER, PAGE],
    });
  });

  test("the configuration check runs the adapter with the entered pair and persists nothing", async () => {
    const config = { siteUrl: SITE, items: [] };

    const result = await service.checkConfigReadiness({
      workspaceId: "workspace",
      userId: "user",
      connectorType: TYPE,
      configJson: config,
      credential: { username: TOKEN_ID, secret: TOKEN_SECRET },
    });

    assert.deepEqual(result, { ready: true });
    assert.equal(
      checkReadiness.mock.calls[0]?.[0].accessToken,
      JSON.stringify({ username: TOKEN_ID, secret: TOKEN_SECRET }),
    );
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
  });

  test("a token the site does not know is refused at create, persisting nothing", async () => {
    const error = await rejection(
      createBookstack(
        { siteUrl: SITE, items: [] },
        { credential: { username: TOKEN_ID, secret: "not-the-secret" } },
      ),
    );
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "CONNECTOR_CONFIG_NOT_READY");
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
    assert.ok(!JSON.stringify(error).includes("not-the-secret"));
  });

  test("creating it without a credential is refused and persists nothing", async () => {
    const error = await rejection(
      createBookstack({ siteUrl: SITE, items: [] }, { credential: undefined }),
    );
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "CONNECTOR_CREDENTIAL_REQUIRED");
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
  });

  test("a token id containing a colon is refused on create, check and rotate without echoing it", async () => {
    await createBookstack({ siteUrl: SITE, items: [] });
    const colon = { username: "id:with-colon", secret: TOKEN_SECRET };
    const before = storedCredential();

    for (const attempt of [
      createBookstack(
        { siteUrl: OTHER_SITE, items: [] },
        { name: "Other", credential: colon },
      ),
      service.checkConfigReadiness({
        workspaceId: "workspace",
        userId: "user",
        connectorType: TYPE,
        configJson: { siteUrl: SITE, items: [] },
        credential: colon,
      }),
      rotate(colon),
    ]) {
      const error = await rejection(attempt);
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "CONNECTOR_CREDENTIAL_USERNAME_INVALID");
      assert.ok(!JSON.stringify(error).includes("id:with-colon"));
    }
    assert.equal(connectors.size, 1);
    assert.deepEqual(storedCredential(), before);
  });
});

// ---- (b) rotate: a new { username, secret } pair keeps identity and readiness

describe("rotating the BookStack token", () => {
  test("a new id and secret replace both stored parts, keep the account identity and the connector stays ready", async () => {
    await createBookstack({ siteUrl: SITE, items: [PAGE] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;
    checkReadiness.mockClear();

    const status = await rotate();

    assert.deepEqual(status, {
      credentialConfigured: true,
      displayName: NEW_TOKEN_ID,
    });
    assert.deepEqual(storedCredential(), {
      username: NEW_TOKEN_ID,
      secret: NEW_TOKEN_SECRET,
    });
    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
    assert.equal(accounts.get("acc_1")?.displayName, NEW_TOKEN_ID);
    assert.equal(accounts.get("acc_1")?.status, "active");
    assert.equal(accounts.size, 1);
    assert.equal(connectors.get("conn_1")?.oauthAccountId, "acc_1");
    assert.equal(checkReadiness.mock.calls.length, 0);
    const rotated = repo.updateOAuthAccountCredentialRecord.mock.calls[0]?.[0];
    for (const part of [NEW_TOKEN_ID, NEW_TOKEN_SECRET]) {
      assert.ok(!rotated.accessTokenEncrypted.includes(part));
      assert.ok(!rotated.providerAccountId.includes(part));
    }
    assert.deepEqual(credentialIdentity.mock.calls.at(-1)?.[1], {
      username: NEW_TOKEN_ID,
      secret: NEW_TOKEN_SECRET,
    });

    // The next sync hands the adapter the NEW pair and is queued, not skipped.
    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    assert.equal(
      checkReadiness.mock.calls[0]?.[0].accessToken,
      JSON.stringify({ username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET }),
    );
  });

  test("rotating only the secret under the same token id works the same way", async () => {
    await createBookstack({ siteUrl: SITE, items: [] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;

    await rotate({ username: TOKEN_ID, secret: NEW_TOKEN_SECRET });

    assert.deepEqual(storedCredential(), {
      username: TOKEN_ID,
      secret: NEW_TOKEN_SECRET,
    });
    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
    assert.equal(accounts.get("acc_1")?.displayName, TOKEN_ID);
  });

  test("rotating after the site revoked the token recovers the account from reauth_required", async () => {
    await createBookstack({ siteUrl: SITE, items: [PAGE] });
    // The site revokes the original token.
    issued.set(SITE, [{ username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET }]);

    const skipped = await scheduledRun().result;
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, "reauth_required");
    assert.equal(accounts.get("acc_1")?.status, "reauth_required");

    const status = await rotate();

    assert.equal(status.credentialConfigured, true);
    assert.equal(accounts.get("acc_1")?.status, "active");
    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-2" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
  });

  test("a missing connector cannot be rotated", async () => {
    const missing = await rejection(rotate(undefined, "conn_404"));
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.code, "CONNECTOR_NOT_FOUND");
  });
});

// ---- (c) the Ghost facts hold for the BookStack manifest shape -------------

describe("the BookStack connector keeps the generic api_key + selection behaviour", () => {
  test("an empty selection is ready (never selection_required) and a scheduled sync is queued", async () => {
    const created = await createBookstack({ siteUrl: SITE, items: [] });
    assert.deepEqual(created.connector.configJson, {
      siteUrl: SITE,
      items: [],
    });

    const omitted = await createBookstack(
      { siteUrl: OTHER_SITE },
      { name: "No items key" },
    );
    assert.deepEqual(omitted.connector.configJson, { siteUrl: OTHER_SITE });

    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
  });

  test("a selection of books, chapters and pages is saved as given", async () => {
    const items = [BOOK, CHAPTER, PAGE];
    const created = await createBookstack({ siteUrl: SITE, items });
    assert.deepEqual(created.connector.configJson, { siteUrl: SITE, items });
  });

  test("the schema rejects a malformed selection item, a duplicate, an http site and a stray key", async () => {
    const bad: Array<Record<string, unknown>> = [
      { siteUrl: SITE, items: [{ id: "book:0", kind: "book" }] },
      { siteUrl: SITE, items: [{ id: "page:012", kind: "page" }] },
      { siteUrl: SITE, items: [{ id: "shelf:3", kind: "book" }] },
      { siteUrl: SITE, items: [{ id: "page:12345678901", kind: "page" }] },
      { siteUrl: SITE, items: [{ id: BOOK.id }] },
      { siteUrl: SITE, items: [{ id: "book:3", kind: "shelf" }] },
      { siteUrl: SITE, items: [BOOK, { ...BOOK }] },
      { siteUrl: "http://wiki.example.com", items: [] },
      { siteUrl: SITE, items: [], extra: true },
    ];
    for (const config of bad) {
      const error = await rejection(createBookstack(config));
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "CONNECTOR_SCHEMA_VALIDATION_FAILED");
    }
    assert.equal(repo.createCredentialConnectorRecord.mock.calls.length, 0);
  });

  test("a second connector for the same site is a 409 whatever its token or selection; another site or subfolder is accepted", async () => {
    await createBookstack({ siteUrl: SITE, items: [] }, { name: "First" });

    const sameSite = await rejection(
      createBookstack({ siteUrl: SITE, items: [BOOK] }, { name: "Second" }),
    );
    assert.equal(sameSite.statusCode, 409);
    assert.equal(sameSite.code, "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS");

    const otherToken = await rejection(
      createBookstack(
        { siteUrl: `${SITE}/`, items: [] },
        {
          name: "Third",
          credential: { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET },
        },
      ),
    );
    assert.equal(otherToken.statusCode, 409);
    assert.equal(otherToken.code, "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS");
    assert.equal(connectors.size, 1);

    await createBookstack(
      { siteUrl: OTHER_SITE, items: [] },
      { name: "Fourth" },
    );
    await createBookstack(
      { siteUrl: SUBFOLDER_SITE, items: [] },
      {
        name: "Fifth",
        credential: { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET },
      },
    );
    assert.equal(connectors.size, 3);
    assert.equal(
      new Set([...accounts.values()].map((a) => a.providerAccountId)).size,
      3,
    );
  });

  test("a PATCH of the selection alone keeps the account, identity and both token parts, and the connector stays ready", async () => {
    await createBookstack({ siteUrl: SITE, items: [BOOK, PAGE] });
    const identityBefore = accounts.get("acc_1")?.providerAccountId;
    const tokenBefore = accounts.get("acc_1")?.accessTokenEncrypted;

    const next = { siteUrl: SITE, items: [] };
    const updated = await patch("conn_1", next);

    assert.deepEqual(updated.connector.configJson, next);
    assert.equal(updated.connector.credentialConfigured, true);
    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
    assert.equal(accounts.get("acc_1")?.accessTokenEncrypted, tokenBefore);
    assert.equal(accounts.get("acc_1")?.status, "active");
    assert.deepEqual(storedCredential(), {
      username: TOKEN_ID,
      secret: TOKEN_SECRET,
    });

    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-1" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
    assert.equal(accounts.get("acc_1")?.status, "active");
  });

  test("a PATCH that re-points siteUrl to another origin is refused by the endpoint lock and persists nothing", async () => {
    await createBookstack({ siteUrl: SITE, items: [BOOK] });

    const error = await rejection(
      patch("conn_1", { siteUrl: OTHER_ORIGIN, items: [BOOK] }),
    );

    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "CONNECTOR_CREDENTIAL_ENDPOINT_LOCKED");
    assert.ok(!error.message.includes("evil.example.org"));
    assert.equal(repo.updateSourceConnectorRecord.mock.calls.length, 0);
    assert.equal(connectors.get("conn_1")?.configJson.siteUrl, SITE);
  });

  // The platform does not compare identities on a PATCH. The reconnect signal for
  // a same-origin site change (a subfolder) is the adapter's readiness check,
  // which runs the stored token against the new site base: the sync is skipped
  // with reauth_required and the account is marked. Rotating the token then
  // re-derives the identity from the connector's CURRENT config and recovers it.
  test("a same-origin siteUrl change makes readiness reauth_required until the token is rotated, and the rotate re-derives the identity", async () => {
    const original = { siteUrl: SITE, items: [BOOK] };
    await createBookstack(original);
    const identityBefore = String(accounts.get("acc_1")?.providerAccountId);
    assert.equal(
      identityBefore,
      identityOf(original, { username: TOKEN_ID, secret: TOKEN_SECRET }),
    );
    const next = { siteUrl: SUBFOLDER_SITE, items: [BOOK] };

    const updated = await patch("conn_1", next);

    assert.deepEqual(updated.connector.configJson, next);
    assert.equal(accounts.get("acc_1")?.providerAccountId, identityBefore);
    assert.equal(accounts.get("acc_1")?.status, "active");

    // The subfolder site never issued the stored token.
    checkReadiness.mockClear();
    const skipped = await scheduledRun().result;

    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, "reauth_required");
    const readiness = checkReadiness.mock.calls[0]?.[0];
    assert.deepEqual(readiness?.config, next);
    assert.equal(
      readiness?.accessToken,
      JSON.stringify({ username: TOKEN_ID, secret: TOKEN_SECRET }),
    );
    assert.equal(accounts.get("acc_1")?.status, "reauth_required");

    // Rotating to the token the new site issued recovers the account, with the
    // identity of the new site.
    await rotate();

    const account = accounts.get("acc_1");
    assert.equal(account?.status, "active");
    assert.equal(
      account?.providerAccountId,
      identityOf(next, { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET }),
    );
    assert.notEqual(account?.providerAccountId, identityBefore);
    const { enqueue, result } = scheduledRun(
      vi.fn(async () => ({ id: "job-3" })),
    );
    const outcome = await result;
    assert.equal(outcome.skipped, undefined);
    assert.equal(enqueue.mock.calls.length, 1);
  });

  test("the identity changes with the site but not with either token part", () => {
    const base = identityOf(
      { siteUrl: SITE },
      { username: TOKEN_ID, secret: TOKEN_SECRET },
    );
    assert.equal(
      base,
      identityOf(
        { siteUrl: SITE },
        { username: NEW_TOKEN_ID, secret: NEW_TOKEN_SECRET },
      ),
    );
    assert.equal(
      base,
      identityOf(
        { siteUrl: `${SITE}/` },
        { username: TOKEN_ID, secret: TOKEN_SECRET },
      ),
    );
    assert.notEqual(
      base,
      identityOf(
        { siteUrl: SUBFOLDER_SITE },
        { username: TOKEN_ID, secret: TOKEN_SECRET },
      ),
    );
    assert.notEqual(
      base,
      identityOf(
        { siteUrl: OTHER_SITE },
        { username: TOKEN_ID, secret: TOKEN_SECRET },
      ),
    );
    assert.throws(() =>
      identityOf({ siteUrl: SITE }, { username: "", secret: TOKEN_SECRET }),
    );
  });
});
