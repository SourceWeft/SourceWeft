import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, test } from "vitest";
import {
  bootSsoTestHarness,
  closeSsoTestHarness,
  createOrganization,
  setProviderDomainVerified,
  signUpUser,
  SsoTestClient,
  type SsoTestHarness,
} from "../enterprise-sso/sso-test-helpers";
import {
  startMockOidcServer,
  type MockOidcClaims,
  type MockOidcServer,
} from "../../test/mock-oidc-server";

/**
 * Every authentication entry point refuses a suspended account (Issue #783),
 * against the real Better Auth runtime, the real `session.create.before` hook,
 * the real `/api/auth/*` backstop (through `createApp`) and a mock IdP. Needs a
 * database; runs under vitest.database.config.ts (`pnpm test:database`).
 *
 * Two distinct mechanisms are exercised:
 *  - the `session.create.before` database hook, the one gate every sign-in
 *    method funnels through (`internalAdapter.createSession`), which refuses a
 *    NEW session for a suspended user (password, email code, SSO callback); and
 *  - session revocation at suspend time, which closes tokens already handed out
 *    (the one-time token and the OAuth authorization code both re-check that
 *    their underlying session still exists), plus the `requireSession` /
 *    `/api/auth/*` backstops for a cookie that is still live because suspension
 *    was recorded without revoking.
 *
 * Modules that import `@sourceweft/db` are imported only AFTER the harness has
 * repointed DATABASE_URL at the isolated clone, so the shared DB singleton — and
 * the global `auth` instance that `createApp`/`requireSession` use — targets this
 * suite's own database.
 */

const PASSWORD = "correct horse battery staple";
const SSO_DOMAIN = "suspended-sso.test";

type Store = typeof import("./store");
type DevicesService = typeof import("../devices/service");
type DevicesAccess = typeof import("../devices/access");
type AuthSessionMiddleware = typeof import("../../api/middleware/auth-session");
type AppModule = typeof import("../../api/app");
type SharedConfig = typeof import("../../shared/config");
type AuthContext = Awaited<SsoTestHarness["auth"]["$context"]>;

let harness: SsoTestHarness;
let mock: MockOidcServer;
let store: Store;
let devicesService: DevicesService;
let devicesAccess: DevicesAccess;
let requireSession: AuthSessionMiddleware["requireSession"];
let createApp: AppModule["createApp"];
let config: SharedConfig["config"];
let provisionExtensionOAuthClient: typeof import("../auth/extension-oauth-client")["provisionExtensionOAuthClient"];
let authContext: AuthContext;
let ssoProviderId: string;

/** A distinct client IP per sign-in so unrelated attempts share no rate bucket. */
let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  const n = ipCounter;
  return `172.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

function setCookies(response: Response): string[] {
  return (
    (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ??
    []
  );
}

/** Whether a response set a non-empty session cookie. */
function hasSessionCookie(response: Response): boolean {
  return setCookies(response).some((cookie) => {
    const match = /session_token=([^;]*)/i.exec(cookie);
    return match !== null && match[1] !== "";
  });
}

/** Collapse Set-Cookie headers into a replayable Cookie header (non-empty only). */
function cookieHeaderFrom(response: Response): string {
  return setCookies(response)
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => {
      const sep = pair.indexOf("=");
      return sep > 0 && pair.slice(sep + 1) !== "";
    })
    .join("; ");
}

/** Password sign-in through the real handler; returns the live session cookie. */
async function signInForCookie(email: string): Promise<string> {
  const response = await harness.auth.handler(
    new Request(`${harness.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": nextIp(),
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  assert.equal(response.status, 200, await response.clone().text());
  const cookie = cookieHeaderFrom(response);
  assert.ok(cookie, "expected a session cookie after sign-in");
  return cookie;
}

async function sessionRowCount(userId: string): Promise<number> {
  const result = await harness.schema.database.query<{ n: number }>(
    `select count(*)::int as n from session where "userId" = $1`,
    [userId],
  );
  return result.rows[0]?.n ?? 0;
}

const tokenHashOf = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function pkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Register an OIDC provider for {@link SSO_DOMAIN} on the mock IdP. */
async function registerOidcProvider(
  owner: SsoTestClient,
  organizationId: string,
): Promise<string> {
  const providerId = `prov-suspend-${randomUUID().slice(0, 8)}`;
  const response = await owner.withFreshIp().jsonRequest("/sso/register", {
    providerId,
    issuer: mock.issuer,
    domain: SSO_DOMAIN,
    organizationId,
    oidcConfig: {
      clientId: mock.clientId,
      clientSecret: mock.clientSecret,
      tokenEndpointAuthentication: "client_secret_basic",
      skipDiscovery: true,
      pkce: false,
      scopes: ["openid", "email", "profile"],
      authorizationEndpoint: `${mock.issuer}/authorize`,
      tokenEndpoint: `${mock.issuer}/token`,
      jwksEndpoint: `${mock.issuer}/jwks`,
      userInfoEndpoint: `${mock.issuer}/userinfo`,
      mapping: { email: "email", name: "name" },
    },
  });
  assert.equal(response.status, 200, await response.clone().text());
  return providerId;
}

type SsoSignInResult = { callback?: Response; client: SsoTestClient };

/** Drive one full OIDC sign-in and return the (replayed) callback response. */
async function signInViaSso(claims: MockOidcClaims): Promise<SsoSignInResult> {
  mock.setClaims(claims);
  const client = new SsoTestClient(harness.auth, harness.baseUrl);
  const signIn = await client.jsonRequest("/sign-in/sso", {
    providerId: ssoProviderId,
    callbackURL: "http://localhost:3000/sso-complete",
  });
  assert.equal(signIn.status, 200, await signIn.clone().text());
  const { url } = (await signIn.clone().json()) as { url?: string };
  assert.ok(url, "expected an authorization URL");

  const authorize = await fetch(url, { redirect: "manual" });
  const location = authorize.headers.get("location");
  assert.ok(location, `mock IdP did not redirect (status ${authorize.status})`);
  const callbackUrl = new URL(location);
  const callbackPath = `${callbackUrl.pathname.replace(/^\/api\/auth/, "")}${callbackUrl.search}`;
  const callback = await client.request(callbackPath, { method: "GET" });
  return { callback, client };
}

beforeAll(async () => {
  mock = await startMockOidcServer();
  harness = await bootSsoTestHarness("auth_entry_suspension", {
    mode: "runtime",
    trustedOrigins: [mock.issuer],
  });

  store = await import("./store");
  devicesService = await import("../devices/service");
  devicesAccess = await import("../devices/access");
  requireSession = (await import("../../api/middleware/auth-session"))
    .requireSession;
  createApp = (await import("../../api/app")).createApp;
  config = (await import("../../shared/config")).config;
  provisionExtensionOAuthClient = (
    await import("../auth/extension-oauth-client")
  ).provisionExtensionOAuthClient;
  authContext = await harness.auth.$context;

  // One SSO provider for the social-callback test.
  const owner = await signUpUser(harness, "ssoOwner", { verified: true });
  const org = await createOrganization(harness, {
    ownerUserId: owner.userId,
    kind: "team",
    name: "SSO Team",
  });
  ssoProviderId = await registerOidcProvider(owner.client, org);
  await setProviderDomainVerified(harness, ssoProviderId);

  // One OAuth client (valid redirect URI we control, not the config placeholder)
  // for the authorization-code test.
  await provisionExtensionOAuthClient(harness.schema.database, {
    clientId: config.auth.extensionClientId,
    redirectUri: `${config.auth.webBaseUrl}/oauth-entry-callback`,
    resource: config.auth.baseUrl,
  });
}, 120_000);

afterAll(async () => {
  await closeSsoTestHarness(harness);
  await mock?.close();
});

test("password sign-in is refused for a suspended account and allowed after lifting", async () => {
  const user = await signUpUser(harness, "pwUser", { verified: true });
  const before = await sessionRowCount(user.userId);

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  const client = new SsoTestClient(harness.auth, harness.baseUrl);
  const refused = await client.jsonRequest("/sign-in/email", {
    email: user.email,
    password: PASSWORD,
  });
  assert.equal(refused.status, 403, await refused.clone().text());
  assert.equal(
    ((await refused.json()) as { code?: string }).code,
    "ACCOUNT_SUSPENDED",
  );
  // The before-hook aborts the create, so no session row was written.
  assert.equal(await sessionRowCount(user.userId), before);

  await store.liftSuspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
  });
  const allowed = await new SsoTestClient(
    harness.auth,
    harness.baseUrl,
  ).jsonRequest("/sign-in/email", { email: user.email, password: PASSWORD });
  assert.equal(allowed.status, 200, await allowed.clone().text());
});

test("email-code sign-in is refused for a suspended account", async () => {
  const user = await signUpUser(harness, "otpUser", { verified: true });
  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  const client = new SsoTestClient(harness.auth, harness.baseUrl);
  const send = await client.jsonRequest("/email-otp/send-verification-otp", {
    email: user.email,
    type: "sign-in",
  });
  assert.equal(send.status, 200, await send.clone().text());

  // The OTP is stored in plaintext (storeToken: "plain") as "<otp>:<attempts>".
  const stored = await harness.schema.database.query<{ value: string }>(
    `select value from verification where identifier = $1`,
    [`sign-in-otp-${user.email}`],
  );
  const otp = stored.rows[0]?.value.split(":")[0];
  assert.ok(otp, "expected a stored sign-in OTP");

  const refused = await client.jsonRequest("/sign-in/email-otp", {
    email: user.email,
    otp,
  });
  assert.equal(refused.status, 403, await refused.clone().text());
  assert.equal(
    ((await refused.json()) as { code?: string }).code,
    "ACCOUNT_SUSPENDED",
  );
});

test("a live cookie is refused by the /api/auth backstop, except sign-out", async () => {
  const user = await signUpUser(harness, "cookieUser", { verified: true });
  const cookie = await signInForCookie(user.email);

  // Record the suspension WITHOUT revoking, so the session row stays live.
  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  const app = createApp();

  const getSession = await app.request("http://localhost/api/auth/get-session", {
    headers: { cookie, "x-forwarded-for": nextIp() },
  });
  assert.equal(getSession.status, 403, await getSession.clone().text());
  assert.equal(
    ((await getSession.json()) as { code?: string }).code,
    "ACCOUNT_SUSPENDED",
  );

  // Sign-out must still work so the suspended user can clear their cookie.
  const signOut = await app.request("http://localhost/api/auth/sign-out", {
    method: "POST",
    headers: { cookie, "x-forwarded-for": nextIp() },
  });
  assert.equal(signOut.status, 200, await signOut.clone().text());
});

test("requireSession returns null for a suspended user's live cookie", async () => {
  const user = await signUpUser(harness, "reqUser", { verified: true });
  const cookie = await signInForCookie(user.email);

  const context = (raw: Request) =>
    ({ req: { raw } }) as unknown as import("hono").Context;
  const makeRequest = () =>
    new Request("http://localhost/v1/anything", { headers: { cookie } });

  // Not suspended: a session comes back.
  const present = await requireSession(context(makeRequest()));
  assert.ok(present, "expected a session before suspension");
  assert.equal(present.user.id, user.userId);

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  // Suspended (fresh request so the per-request cache does not mask it): null.
  assert.equal(await requireSession(context(makeRequest())), null);
});

test("a one-time token minted before suspension cannot be redeemed afterwards", async () => {
  const user = await signUpUser(harness, "ottUser", { verified: true });

  const generated = await user.client.request("/one-time-token/generate", {
    method: "GET",
  });
  assert.equal(generated.status, 200, await generated.clone().text());
  const { token } = (await generated.json()) as { token: string };
  assert.ok(token);

  // Suspend the way production does: record, then revoke the open sessions.
  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });
  await authContext.internalAdapter.deleteUserSessions(user.userId);

  // The token points at a session that no longer exists → redemption fails.
  const verify = await new SsoTestClient(
    harness.auth,
    harness.baseUrl,
  ).jsonRequest("/one-time-token/verify", { token });
  assert.notEqual(verify.status, 200, await verify.clone().text());
});

test("an OAuth authorization code obtained before suspension cannot be exchanged", async () => {
  const user = await signUpUser(harness, "oauthUser", { verified: true });
  const redirectUri = `${config.auth.webBaseUrl}/oauth-entry-callback`;

  const proof = pkce();
  const query = new URLSearchParams({
    client_id: config.auth.extensionClientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile email offline_access",
    state: randomUUID(),
    code_challenge: proof.challenge,
    code_challenge_method: "S256",
    resource: config.auth.baseUrl,
  });
  const authorization = await user.client.request(
    `/oauth2/authorize?${query}`,
    { headers: { accept: "application/json" } },
  );
  assert.equal(authorization.status, 200, await authorization.clone().text());
  const authorizationBody = (await authorization.json()) as {
    url?: string;
  };
  assert.ok(authorizationBody.url);
  const nextUrl = new URL(authorizationBody.url, config.auth.webBaseUrl);
  let callback = nextUrl;
  if (nextUrl.pathname === "/auth/consent") {
    const consent = await user.client.request("/oauth2/consent", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ accept: true, oauth_query: nextUrl.search.slice(1) }),
    });
    assert.equal(consent.status, 200, await consent.clone().text());
    const consentBody = (await consent.json()) as { url?: string };
    assert.ok(consentBody.url);
    callback = new URL(consentBody.url);
  }
  const code = callback.searchParams.get("code");
  assert.ok(code, "expected an authorization code");

  // Suspend + revoke sessions. The authorization code is bound to the session
  // that issued it; the token endpoint re-checks that session still exists.
  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });
  await authContext.internalAdapter.deleteUserSessions(user.userId);

  const exchange = await harness.auth.handler(
    new Request(`${harness.baseUrl}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.auth.extensionClientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: proof.verifier,
        resource: config.auth.baseUrl,
      }),
    }),
  );
  assert.equal(exchange.status, 400, await exchange.clone().text());
});

test("createNativeAccess refuses a suspended owner and succeeds after lifting", async () => {
  const user = await signUpUser(harness, "nativeUser", { verified: true });
  const credential = randomBytes(32).toString("base64url");
  const deviceId = randomUUID();
  await harness.schema.db.insert(harness.schema.localDevices).values({
    id: deviceId,
    userId: user.userId,
    name: "Test Mac",
    tokenHash: tokenHashOf(credential),
  });
  const { ticket } = await devicesService.createEnrollment(
    user.userId,
    `sess-${randomUUID()}`,
  );

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });
  await assert.rejects(
    devicesAccess.createNativeAccess(ticket, credential, "/home/u"),
    (error: unknown) =>
      (error as { code?: string }).code === "DEVICE_CREDENTIAL_INVALID",
  );

  await store.liftSuspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
  });
  // The refused attempt rolled its enrollment delete back, so the ticket stands.
  const granted = await devicesAccess.createNativeAccess(
    ticket,
    credential,
    "/home/u",
  );
  assert.equal(granted.deviceId, deviceId);
});

test("claimEnrollment refuses a suspended owner with ENROLLMENT_EXPIRED", async () => {
  const user = await signUpUser(harness, "claimUser", { verified: true });
  const { ticket } = await devicesService.createEnrollment(user.userId);

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  await assert.rejects(
    devicesService.claimEnrollment(ticket, "My PC"),
    (error: unknown) =>
      (error as { code?: string }).code === "ENROLLMENT_EXPIRED",
  );
  // No device credential was issued.
  const devices = await harness.schema.database.query<{ n: number }>(
    `select count(*)::int as n from local_devices where user_id = $1`,
    [user.userId],
  );
  assert.equal(devices.rows[0]?.n, 0);
});

test("the local folders/register endpoint refuses a suspended owner's device", async () => {
  const user = await signUpUser(harness, "folderUser", { verified: true });
  const credential = randomBytes(32).toString("base64url");
  await harness.schema.db.insert(harness.schema.localDevices).values({
    id: randomUUID(),
    userId: user.userId,
    name: "Test Mac",
    tokenHash: tokenHashOf(credential),
  });

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: user.userId,
    reason: "spam",
  });

  const app = createApp();
  const response = await app.request(
    "http://localhost/v1/local-devices/folders/register",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${credential}`,
        "content-type": "application/json",
        "x-forwarded-for": nextIp(),
      },
      body: JSON.stringify({
        id: randomUUID(),
        name: "Docs",
        path: "/home/u/docs",
      }),
    },
  );
  assert.equal(response.status, 401, await response.clone().text());
  // No folder grant was created for the suspended owner.
  const grants = await harness.schema.database.query<{ n: number }>(
    `select count(*)::int as n from local_folder_grants where user_id = $1`,
    [user.userId],
  );
  assert.equal(grants.rows[0]?.n, 0);
});

test("the social/SSO callback redirects to the error page with ACCOUNT_SUSPENDED", async () => {
  const email = `sso-${randomUUID()}@${SSO_DOMAIN}`;
  const claims: MockOidcClaims = {
    sub: `sso-${randomUUID()}`,
    email,
    email_verified: true,
    name: "SSO User",
  };

  // First sign-in provisions the user and sets a session.
  const first = await signInViaSso(claims);
  assert.ok(first.callback, "expected a first callback");
  assert.equal(first.callback.status, 302, await first.callback.clone().text());
  assert.ok(
    hasSessionCookie(first.callback),
    "first SSO sign-in should set a session cookie",
  );

  const userRow = await harness.schema.database.query<{ id: string }>(
    `select id from "user" where lower(email) = $1`,
    [email.toLowerCase()],
  );
  const userId = userRow.rows[0]?.id;
  assert.ok(userId, "expected a provisioned user");

  await store.suspensionRecord({
    actorUserId: "admin",
    targetUserId: userId,
    reason: "spam",
  });

  // Second sign-in: the session create is refused inside the callback, which
  // turns the thrown APIError into a 302 to the error page carrying the code.
  const second = await signInViaSso(claims);
  assert.ok(second.callback, "expected a second callback");
  assert.equal(second.callback.status, 302, await second.callback.clone().text());
  const location = second.callback.headers.get("location");
  assert.ok(
    location?.includes("ACCOUNT_SUSPENDED"),
    `expected ACCOUNT_SUSPENDED in ${location}`,
  );
  assert.ok(
    !hasSessionCookie(second.callback),
    "a refused SSO sign-in must not set a session cookie",
  );
});
