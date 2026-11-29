import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  consume: vi.fn(),
  createState: vi.fn(),
  findAccount: vi.fn(),
  findState: vi.fn(),
  findReauthorizable: vi.fn(),
  reauthorize: vi.fn(),
  createAccount: vi.fn(),
  markReauth: vi.fn(),
  updateToken: vi.fn(),
  startAuthorization: vi.fn(),
  finishAuthorization: vi.fn(),
  revokeAuthorization: vi.fn(),
  exchangeOAuthCode: vi.fn(),
  refreshOAuthToken: vi.fn(),
}));

vi.mock("./permissions", () => ({
  requireConnectorWorkspace: mocks.workspace,
}));
vi.mock("../../shared/config", () => ({
  config: { auth: { baseUrl: "https://api.sourceweft.test" } },
}));
vi.mock("../../shared/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../shared/team-secrets", () => ({
  encryptTeamSecret: vi.fn(async (value: string) => `enc(${value})`),
  decryptTeamSecret: vi.fn(async (value: string) =>
    value.startsWith("enc(") ? value.slice(4, -1) : value,
  ),
}));
vi.mock("../user-suspension/store", () => ({
  isUserSuspended: async () => false,
}));
vi.mock("./repository", () => ({
  consumeOAuthStateRecord: mocks.consume,
  createOAuthAccountRecord: mocks.createAccount,
  createOAuthStateRecord: mocks.createState,
  findOAuthAccountRecord: mocks.findAccount,
  findOAuthStateRecord: mocks.findState,
  findReauthorizableOAuthAccountRecord: mocks.findReauthorizable,
  reauthorizeOAuthAccountRecord: mocks.reauthorize,
  markOAuthAccountReauthRequiredRecord: mocks.markReauth,
  updateOAuthAccountTokenRecord: mocks.updateToken,
}));

import { logger } from "../../shared/logger";
import { ConnectorError } from "./errors";
import { ConnectorOAuthService } from "./oauth-service";
import { ConnectorRegistry } from "./registry";

const brokeredManifest = {
  type: "composio_gmail",
  displayName: "Gmail (Composio)",
  auth: {
    kind: "brokered" as const,
    broker: "composio",
    scopes: ["gmail.readonly"],
  },
};

const notionManifest = {
  type: "notion",
  displayName: "Notion",
  auth: {
    kind: "oauth2" as const,
    authorizationUrl: "https://notion.example/oauth",
    tokenUrl: "https://notion.example/token",
    scopes: ["read"],
  },
};

const brokeredAdapter = {
  getManifest: () => brokeredManifest,
  exchangeOAuthCode: vi.fn(),
  refreshOAuthToken: vi.fn(),
  startAuthorization: mocks.startAuthorization,
  finishAuthorization: mocks.finishAuthorization,
  revokeAuthorization: mocks.revokeAuthorization,
};

const notionAdapter = {
  getManifest: () => notionManifest,
  exchangeOAuthCode: mocks.exchangeOAuthCode,
  refreshOAuthToken: mocks.refreshOAuthToken,
};

const registry = {
  getManifest: (connectorType: string) =>
    connectorType === "composio_gmail" ? brokeredManifest : notionManifest,
  getAdapter: (connectorType: string) =>
    connectorType === "composio_gmail" ? brokeredAdapter : notionAdapter,
};

const service = new ConnectorOAuthService(registry as never);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.workspace.mockResolvedValue({
    workspace: { id: "workspace", organizationId: "team" },
  });
});

describe("start", () => {
  it("calls the brokered adapter with the callback URL and owner ref, then stores the returned attemptRef", async () => {
    mocks.startAuthorization.mockResolvedValue({
      authorizationUrl: "https://composio.example/authorize/abc",
      attemptRef: "attempt_1",
    });
    mocks.createState.mockResolvedValue({ id: "state-row" });

    const result = await service.start({
      workspaceId: "workspace",
      userId: "user",
      connectorType: "composio_gmail",
    });

    expect(mocks.workspace).toHaveBeenCalledWith({
      workspaceId: "workspace",
      userId: "user",
      permission: "connector.manage",
    });
    expect(mocks.startAuthorization).toHaveBeenCalledTimes(1);

    const call = mocks.startAuthorization.mock.calls[0]?.[0];
    expect(call.ownerRef).toBe("ws_workspace");
    const calledUrl = new URL(call.callbackUrl);
    expect(calledUrl.origin + calledUrl.pathname).toBe(
      "https://api.sourceweft.test/v1/connectors/oauth/composio_gmail/callback",
    );
    const state = calledUrl.searchParams.get("state");
    expect(state).toBeTruthy();
    expect(call.callbackUrl.endsWith(`?state=${state}`)).toBe(true);

    expect(mocks.createState).toHaveBeenCalledTimes(1);
    const stateArgs = mocks.createState.mock.calls[0]?.[0];
    expect(stateArgs.attemptRef).toBe("attempt_1");
    expect(stateArgs.connectorType).toBe("composio_gmail");
    expect(stateArgs.teamId).toBe("team");
    expect(stateArgs.workspaceId).toBe("workspace");

    expect(result.authorizationUrl).toBe(
      "https://composio.example/authorize/abc",
    );
  });

  it("checks workspace permission before contacting the broker", async () => {
    mocks.workspace.mockRejectedValue(
      new ConnectorError(404, "WORKSPACE_NOT_FOUND", "not found"),
    );

    await expect(
      service.start({
        workspaceId: "workspace",
        userId: "user",
        connectorType: "composio_gmail",
      }),
    ).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
    expect(mocks.startAuthorization).not.toHaveBeenCalled();
    expect(mocks.createState).not.toHaveBeenCalled();
  });

  it("surfaces the adapter's own error code and status from startAuthorization unchanged", async () => {
    mocks.startAuthorization.mockRejectedValue(
      new ConnectorError(
        500,
        "CONNECTOR_OAUTH_CONFIG_MISSING",
        "Gmail (Composio) OAuth is not configured",
      ),
    );

    await expect(
      service.start({
        workspaceId: "workspace",
        userId: "user",
        connectorType: "composio_gmail",
      }),
    ).rejects.toMatchObject({
      statusCode: 500,
      code: "CONNECTOR_OAUTH_CONFIG_MISSING",
    });
    expect(mocks.createState).not.toHaveBeenCalled();
  });
});

describe("finishGlobalCallback (brokered)", () => {
  it("calls finishAuthorization with the stored attemptRef and the callback query, storing the credential encrypted with expiresAt null", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: "https://app.sourceweft.test/dashboard",
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockResolvedValue({
      accessToken: "broker-credential",
      providerAccountId: "ca_1",
      providerAccountEmail: "person@example.com",
      displayName: "Person",
    });
    mocks.findReauthorizable.mockResolvedValue(null);
    mocks.createAccount.mockResolvedValue({ id: "account_1" });

    const callbackParams = {
      state: "state",
      status: "success",
      connected_account_id: "ca_1",
    };
    const result = await service.finishGlobalCallback({
      connectorType: "composio_gmail",
      state: "state",
      callbackParams,
    });

    expect(mocks.finishAuthorization).toHaveBeenCalledWith({
      callbackParams,
      attemptRef: "attempt_1",
      ownerRef: "ws_workspace",
    });
    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        accessTokenEncrypted: "enc(broker-credential)",
        expiresAt: null,
        providerAccountId: "ca_1",
      }),
    );
    expect(result.account).toEqual({ id: "account_1" });
    expect(result.redirectAfter).toBe("https://app.sourceweft.test/dashboard");
  });

  it("fails a second callback that reuses the same (already-consumed) state", async () => {
    mocks.consume.mockResolvedValue(null);

    await expect(
      service.finishGlobalCallback({
        connectorType: "composio_gmail",
        state: "state",
        callbackParams: {},
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_OAUTH_STATE_INVALID" });
    expect(mocks.finishAuthorization).not.toHaveBeenCalled();
  });

  it("fails when the consumed state row carries no attemptRef", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: null,
    });

    await expect(
      service.finishGlobalCallback({
        connectorType: "composio_gmail",
        state: "state",
        callbackParams: {},
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_OAUTH_STATE_INVALID" });
    expect(mocks.finishAuthorization).not.toHaveBeenCalled();
  });

  it("surfaces the adapter's own error code and status from finishAuthorization unchanged", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockRejectedValue(
      new ConnectorError(
        500,
        "CONNECTOR_OAUTH_CONFIG_MISSING",
        "Gmail (Composio) OAuth is not configured",
      ),
    );

    await expect(
      service.finishGlobalCallback({
        connectorType: "composio_gmail",
        state: "state",
        callbackParams: {},
      }),
    ).rejects.toMatchObject({
      statusCode: 500,
      code: "CONNECTOR_OAUTH_CONFIG_MISSING",
    });
    expect(mocks.createAccount).not.toHaveBeenCalled();
  });

  it("revokes the just-created broker connection best-effort and rethrows when storing the credential fails", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockResolvedValue({
      accessToken: "broker-credential",
      providerAccountId: "ca_1",
      providerAccountEmail: "person@example.com",
      displayName: "Person",
    });
    mocks.findReauthorizable.mockResolvedValue(null);
    mocks.createAccount.mockRejectedValue(new Error("db down"));
    mocks.revokeAuthorization.mockResolvedValue(undefined);

    await expect(
      service.finishGlobalCallback({
        connectorType: "composio_gmail",
        state: "state",
        callbackParams: { status: "success", connected_account_id: "ca_1" },
      }),
    ).rejects.toThrow("db down");

    expect(mocks.revokeAuthorization).toHaveBeenCalledWith({
      accessToken: "broker-credential",
    });
  });

  it("still rethrows the original store error when the best-effort broker revoke also fails", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockResolvedValue({
      accessToken: "broker-credential",
      providerAccountId: "ca_1",
      providerAccountEmail: "person@example.com",
      displayName: "Person",
    });
    mocks.findReauthorizable.mockResolvedValue(null);
    mocks.createAccount.mockRejectedValue(new Error("db down"));
    mocks.revokeAuthorization.mockRejectedValue(new Error("broker down too"));

    await expect(
      service.finishGlobalCallback({
        connectorType: "composio_gmail",
        state: "state",
        callbackParams: { status: "success", connected_account_id: "ca_1" },
      }),
    ).rejects.toThrow("db down");

    expect(mocks.revokeAuthorization).toHaveBeenCalledTimes(1);
  });

  it("does not revoke the replaced credential when the broker reused the same connected account on reauthorization", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockResolvedValue({
      accessToken: "broker-credential",
      providerAccountId: "ca_1",
      providerAccountEmail: "person@example.com",
      displayName: "Person",
    });
    mocks.findReauthorizable.mockResolvedValue({ id: "account_1" });
    mocks.findAccount.mockResolvedValue({
      id: "account_1",
      teamId: "team",
      workspaceId: "workspace",
      connectorType: "composio_gmail",
      accessTokenEncrypted: "enc(broker-credential)",
      refreshTokenEncrypted: null,
    });
    mocks.reauthorize.mockResolvedValue({ id: "account_1" });

    await service.finishGlobalCallback({
      connectorType: "composio_gmail",
      state: "state",
      callbackParams: { status: "success", connected_account_id: "ca_1" },
    });

    expect(mocks.reauthorize).toHaveBeenCalledTimes(1);
    expect(mocks.revokeAuthorization).not.toHaveBeenCalled();
  });

  it("revokes the replaced credential on reauthorization when it differs from the new one", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "composio_gmail",
      redirectAfter: null,
      attemptRef: "attempt_1",
    });
    mocks.finishAuthorization.mockResolvedValue({
      accessToken: "broker-credential",
      providerAccountId: "ca_1",
      providerAccountEmail: "person@example.com",
      displayName: "Person",
    });
    mocks.findReauthorizable.mockResolvedValue({ id: "account_1" });
    mocks.findAccount.mockResolvedValue({
      id: "account_1",
      teamId: "team",
      workspaceId: "workspace",
      connectorType: "composio_gmail",
      accessTokenEncrypted: "enc(old-credential)",
      refreshTokenEncrypted: null,
    });
    mocks.reauthorize.mockResolvedValue({ id: "account_1" });

    await service.finishGlobalCallback({
      connectorType: "composio_gmail",
      state: "state",
      callbackParams: { status: "success", connected_account_id: "ca_1" },
    });

    expect(mocks.revokeAuthorization).toHaveBeenCalledWith({
      accessToken: "old-credential",
    });
  });
});

describe("finish (workspace-scoped callback) with a brokered connector", () => {
  it("rejects with a 400 before consuming the single-use state row", async () => {
    await expect(
      service.finish({
        workspaceId: "workspace",
        connectorType: "composio_gmail",
        code: "code",
        state: "state",
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "CONNECTOR_OAUTH_CALLBACK_INVALID",
    });
    expect(mocks.consume).not.toHaveBeenCalled();
  });
});

describe("an adapter without the brokered hooks (e.g. Notion)", () => {
  it("keeps running the standard OAuth2 code exchange", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "notion",
      redirectAfter: null,
      attemptRef: null,
    });
    mocks.exchangeOAuthCode.mockResolvedValue({
      accessToken: "token",
      providerAccountId: null,
    });
    mocks.createAccount.mockResolvedValue({ id: "account_2" });

    const result = await service.finishGlobalCallback({
      connectorType: "notion",
      state: "state",
      code: "code123",
    });

    expect(mocks.exchangeOAuthCode).toHaveBeenCalledTimes(1);
    expect(mocks.finishAuthorization).not.toHaveBeenCalled();
    expect(result.account).toEqual({ id: "account_2" });
  });

  it("still fails without a code, as today", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "user",
      connectorType: "notion",
      redirectAfter: null,
      attemptRef: null,
    });

    await expect(
      service.finishGlobalCallback({
        connectorType: "notion",
        state: "state",
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_OAUTH_CALLBACK_INVALID" });
    expect(mocks.exchangeOAuthCode).not.toHaveBeenCalled();
  });
});

describe("a suspended member completing a connector callback (Issue #783)", () => {
  const suspendedService = new ConnectorOAuthService(
    registry as never,
    async () => true,
  );

  it("fails finishGlobalCallback without exchanging the code or storing a credential", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "suspended-user",
      connectorType: "notion",
      redirectAfter: null,
      attemptRef: null,
    });

    await expect(
      suspendedService.finishGlobalCallback({
        connectorType: "notion",
        state: "state",
        code: "code123",
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_FORBIDDEN", statusCode: 403 });
    expect(mocks.exchangeOAuthCode).not.toHaveBeenCalled();
    expect(mocks.createAccount).not.toHaveBeenCalled();
  });

  it("fails the workspace-scoped finish the same way", async () => {
    mocks.consume.mockResolvedValue({
      workspaceId: "workspace",
      teamId: "team",
      userId: "suspended-user",
      connectorType: "notion",
      redirectAfter: null,
      attemptRef: null,
    });

    await expect(
      suspendedService.finish({
        workspaceId: "workspace",
        connectorType: "notion",
        code: "code123",
        state: "state",
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_FORBIDDEN", statusCode: 403 });
    expect(mocks.exchangeOAuthCode).not.toHaveBeenCalled();
    expect(mocks.createAccount).not.toHaveBeenCalled();
  });
});

describe("usesBrokeredAuthorization", () => {
  it("reflects the connector manifest's auth kind", () => {
    expect(service.usesBrokeredAuthorization("composio_gmail")).toBe(true);
    expect(service.usesBrokeredAuthorization("notion")).toBe(false);
  });
});

describe("getRuntimeToken", () => {
  it("returns the stored brokered credential unchanged and never refreshes it", async () => {
    mocks.findAccount.mockResolvedValue({
      id: "account_1",
      teamId: "team",
      workspaceId: "workspace",
      connectorType: "composio_gmail",
      status: "active",
      expiresAt: null,
      scopes: ["gmail.readonly"],
      accessTokenEncrypted: "enc(broker-credential)",
      refreshTokenEncrypted: null,
    });

    const token = await service.getRuntimeToken({
      teamId: "team",
      workspaceId: "workspace",
      accountId: "account_1",
      connectorType: "composio_gmail",
    });

    expect(token).toBe("broker-credential");
    expect(mocks.refreshOAuthToken).not.toHaveBeenCalled();
    expect(mocks.updateToken).not.toHaveBeenCalled();
  });
});

describe("revokeStoredAuthorization", () => {
  const brokeredAccount = {
    id: "account_1",
    teamId: "team",
    workspaceId: "workspace",
    connectorType: "composio_gmail",
    accessTokenEncrypted: "enc(broker-credential)",
    refreshTokenEncrypted: null,
  };

  it("is a no-op when the adapter has no revokeAuthorization hook", async () => {
    await service.revokeStoredAuthorization({
      ...brokeredAccount,
      connectorType: "notion",
    } as never);

    expect(mocks.revokeAuthorization).not.toHaveBeenCalled();
  });

  it("decrypts the stored credential and calls the adapter's revokeAuthorization", async () => {
    mocks.revokeAuthorization.mockResolvedValue(undefined);

    await service.revokeStoredAuthorization(brokeredAccount as never);

    expect(mocks.revokeAuthorization).toHaveBeenCalledWith({
      accessToken: "broker-credential",
    });
  });

  it("wraps an adapter revoke failure as CONNECTOR_AUTHORIZATION_REVOKE_FAILED", async () => {
    mocks.revokeAuthorization.mockRejectedValue(new Error("provider is down"));

    await expect(
      service.revokeStoredAuthorization(brokeredAccount as never),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "CONNECTOR_AUTHORIZATION_REVOKE_FAILED",
    });
  });

  it("logs the cause (account id, connector type, error code) before throwing the retryable error", async () => {
    mocks.revokeAuthorization.mockRejectedValue(
      new ConnectorError(
        503,
        "GMAIL_UNAVAILABLE",
        "Gmail is temporarily unavailable",
      ),
    );

    await expect(
      service.revokeStoredAuthorization(brokeredAccount as never),
    ).rejects.toMatchObject({ code: "CONNECTOR_AUTHORIZATION_REVOKE_FAILED" });

    expect(logger.error).toHaveBeenCalledWith(
      "connector_authorization_revoke_failed",
      {
        accountId: "account_1",
        connectorType: "composio_gmail",
        code: "GMAIL_UNAVAILABLE",
      },
    );
  });

  it("resolves (so the local delete still proceeds) when the connector's adapter is switched off at deployment level", async () => {
    const switchedOffService = new ConnectorOAuthService(
      new ConnectorRegistry(),
    );

    await expect(
      switchedOffService.revokeStoredAuthorization(brokeredAccount as never),
    ).resolves.toBeUndefined();
    expect(mocks.revokeAuthorization).not.toHaveBeenCalled();
  });
});

describe("markBrokeredAccountReauthRequired", () => {
  const base = {
    teamId: "team",
    workspaceId: "workspace",
    accountId: "account_1",
    connectorType: "composio_gmail",
  };
  const refused = () =>
    new ConnectorError(401, "GMAIL_REAUTH_REQUIRED", "Gmail request failed (401)");

  it("marks the account when the broker refuses the authorization", async () => {
    mocks.markReauth.mockResolvedValue(true);

    await service.markBrokeredAccountReauthRequired({
      ...base,
      error: refused(),
    });

    expect(mocks.markReauth).toHaveBeenCalledWith({
      teamId: "team",
      workspaceId: "workspace",
      accountId: "account_1",
      lastError: expect.any(String),
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "connector_brokered_account_reauth_required",
      { accountId: "account_1", connectorType: "composio_gmail" },
    );
  });

  it.each([
    ["GMAIL_UNAVAILABLE", 503],
    ["GMAIL_RATE_LIMITED", 429],
    ["GMAIL_ACCESS_DENIED", 403],
    ["GMAIL_REQUEST_FAILED", 400],
  ])("leaves the account alone for %s", async (code, status) => {
    await service.markBrokeredAccountReauthRequired({
      ...base,
      error: new ConnectorError(status, code, "failed"),
    });

    expect(mocks.markReauth).not.toHaveBeenCalled();
  });

  it("leaves the account alone for a connector that is not brokered", async () => {
    await service.markBrokeredAccountReauthRequired({
      ...base,
      connectorType: "notion",
      error: new ConnectorError(401, "NOTION_REAUTH_REQUIRED", "refused"),
    });

    expect(mocks.markReauth).not.toHaveBeenCalled();
  });

  it("does nothing without an account", async () => {
    await service.markBrokeredAccountReauthRequired({
      ...base,
      accountId: null,
      error: refused(),
    });

    expect(mocks.markReauth).not.toHaveBeenCalled();
  });

  it("never throws, so the original failure is still the one reported", async () => {
    mocks.markReauth.mockRejectedValue(new Error("database down"));

    await expect(
      service.markBrokeredAccountReauthRequired({ ...base, error: refused() }),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      "connector_brokered_account_mark_failed",
      expect.objectContaining({ accountId: "account_1" }),
    );
  });
});
