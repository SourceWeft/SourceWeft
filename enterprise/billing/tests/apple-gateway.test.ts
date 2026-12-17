import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  sign as signBytes,
  X509Certificate,
} from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APIError, APIException } from "@apple/app-store-server-library";
import { afterAll, beforeAll, test } from "vitest";
import { AppStoreGateway } from "../src/server/providers/apple/gateway";
import { APPLE_ROOT_CERTIFICATES } from "../src/server/providers/apple/root-certificates";
import { toMinorUnits } from "../src/server/providers/apple/service";
import { appleConfig } from "./apple-fixtures";

// A certificate chain shaped like Apple's, made here so that nothing but the
// trust anchor differs from a real App Store signature.
let directory: string;
let root: Buffer;
let chain: string[];
let signingKey: ReturnType<typeof createPrivateKey>;

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "apple-chain-"));
  const file = (name: string) => path.join(directory, name);
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, { stdio: "pipe" });
  const der = (name: string) =>
    new X509Certificate(readFileSync(file(`${name}.pem`))).raw;
  writeFileSync(
    file("extensions.cnf"),
    [
      "[root]",
      "basicConstraints=critical,CA:TRUE",
      "[intermediate]",
      "basicConstraints=critical,CA:TRUE",
      "1.2.840.113635.100.6.2.1=DER:05:00",
      "[leaf]",
      "basicConstraints=critical,CA:FALSE",
      "1.2.840.113635.100.6.11.1=DER:05:00",
    ].join("\n"),
  );
  for (const [name, issuer] of [
    ["root", null],
    ["intermediate", "root"],
    ["leaf", "intermediate"],
  ] as const) {
    openssl(
      "ecparam",
      "-name",
      "prime256v1",
      "-genkey",
      "-noout",
      "-out",
      file(`${name}.key`),
    );
    openssl(
      "req",
      "-new",
      "-sha256",
      "-subj",
      `/CN=Test ${name}`,
      "-key",
      file(`${name}.key`),
      "-out",
      file(`${name}.csr`),
    );
    openssl(
      "x509",
      "-req",
      "-sha256",
      "-days",
      "2",
      "-in",
      file(`${name}.csr`),
      "-extfile",
      file("extensions.cnf"),
      "-extensions",
      name,
      "-out",
      file(`${name}.pem`),
      ...(issuer
        ? [
            "-CA",
            file(`${issuer}.pem`),
            "-CAkey",
            file(`${issuer}.key`),
            "-set_serial",
            name === "leaf" ? "3" : "2",
          ]
        : ["-signkey", file(`${name}.key`), "-set_serial", "1"]),
    );
  }
  root = der("root");
  chain = ["leaf", "intermediate", "root"].map((name) =>
    der(name).toString("base64"),
  );
  signingKey = createPrivateKey(readFileSync(file("leaf.key")));
}, 60_000);

afterAll(() => rmSync(directory, { recursive: true, force: true }));

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
function sign(payload: Record<string, unknown>) {
  const body = `${encode({ alg: "ES256", x5c: chain })}.${encode(payload)}`;
  const signature = signBytes("sha256", Buffer.from(body), {
    key: signingKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${body}.${signature.toString("base64url")}`;
}

const purchaseDate = Date.parse("2026-12-01T00:00:00Z");
const payload = {
  transactionId: "200",
  originalTransactionId: "100",
  bundleId: "example.app",
  productId: "pro.monthly",
  purchaseDate,
  expiresDate: purchaseDate + 30 * 86_400_000,
  environment: "Production",
  inAppOwnershipType: "PURCHASED",
  appAccountToken: "7E3FB20B-4CDB-47CC-936D-99D65F608138",
  price: 9900,
  currency: "USD",
};
const signedNow = () => ({ signedDate: Date.now() });
const gateway = (statuses?: () => Promise<never> | Promise<object>) =>
  new AppStoreGateway(appleConfig, {
    rootCertificates: [root],
    checkRevocation: false,
    statuses: statuses as never,
  });
const invalid = { code: "APPLE_SIGNATURE_INVALID" };

test("the trust anchors are Apple's published root certificates", () => {
  assert.deepEqual(
    APPLE_ROOT_CERTIFICATES.map((certificate) =>
      createHash("sha256").update(certificate).digest("hex").toUpperCase(),
    ),
    [
      "C2B9B042DD57830E7D117DAC55AC8AE19407D38E41D88F3215BC3A890444A050",
      "63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179",
    ],
  );
});

test("reads a correctly signed transaction", async () => {
  const transaction = await gateway().verifyTransaction(
    sign({ ...payload, ...signedNow() }),
  );
  assert.deepEqual(transaction, {
    environment: "production",
    transactionId: "200",
    originalTransactionId: "100",
    productId: "pro.monthly",
    purchasedAt: new Date(payload.purchaseDate),
    expiresAt: new Date(payload.expiresDate),
    revokedAt: null,
    appAccountToken: "7e3fb20b-4cdb-47cc-936d-99d65f608138",
    familyShared: false,
    priceMilliunits: 9900,
    currency: "USD",
  });
});

test("rejects another root, app, environment, and altered or broken text", async () => {
  const good = sign({ ...payload, ...signedNow() });
  await assert.rejects(
    new AppStoreGateway(appleConfig, {
      checkRevocation: false,
    }).verifyTransaction(good),
    invalid,
  );
  await assert.rejects(
    gateway().verifyTransaction(
      sign({ ...payload, ...signedNow(), bundleId: "someone.else" }),
    ),
    invalid,
  );
  // Xcode's simulated store signs nothing, so its data must not be believed.
  await assert.rejects(
    gateway().verifyTransaction(
      sign({ ...payload, ...signedNow(), environment: "Xcode" }),
    ),
    invalid,
  );
  const [header, , signature] = good.split(".");
  const altered = encode({
    ...payload,
    ...signedNow(),
    productId: "pro.yearly",
  });
  await assert.rejects(
    gateway().verifyTransaction([header, altered, signature].join(".")),
    invalid,
  );
  for (const broken of ["", "a.b.c", "not a token"])
    await assert.rejects(gateway().verifyTransaction(broken), invalid);
});

test("reads notifications from both environments and checks the app", async () => {
  const notification = (
    environment: string,
    data: Record<string, unknown> = {},
  ) =>
    sign({
      ...signedNow(),
      notificationType: "DID_CHANGE_RENEWAL_STATUS",
      subtype: "AUTO_RENEW_DISABLED",
      notificationUUID: "n-1",
      version: "2.0",
      data: {
        bundleId: "example.app",
        appAppleId: appleConfig.appAppleId,
        environment,
        signedTransactionInfo: sign({
          ...payload,
          ...signedNow(),
          environment,
        }),
        ...data,
      },
    });
  const production = await gateway().verifyNotification(
    notification("Production"),
  );
  assert.equal(production.id, "n-1");
  assert.equal(production.type, "DID_CHANGE_RENEWAL_STATUS");
  assert.equal(production.subtype, "AUTO_RENEW_DISABLED");
  assert.equal(production.transaction?.transactionId, "200");
  const sandbox = await gateway().verifyNotification(
    notification("Sandbox", { appAppleId: undefined }),
  );
  assert.equal(sandbox.environment, "sandbox");
  await assert.rejects(
    gateway().verifyNotification(notification("Production", { appAppleId: 1 })),
    invalid,
  );
});

test("reads Apple's current state for one subscription", async () => {
  const response = (status: number, extra: Record<string, unknown> = {}) =>
    gateway(async () => ({
      data: [
        {
          lastTransactions: [
            { originalTransactionId: "999", status: 1 },
            {
              originalTransactionId: "100",
              status,
              signedTransactionInfo: sign({
                ...payload,
                ...signedNow(),
                ...extra,
              }),
              signedRenewalInfo: sign({
                ...signedNow(),
                originalTransactionId: "100",
                environment: "Production",
                autoRenewStatus: 1,
              }),
            },
          ],
        },
      ],
    })).getSubscription("production", "100");
  for (const [status, expected] of [
    [1, "active"],
    [2, "expired"],
    [3, "billing_retry"],
    [4, "grace_period"],
    [5, "revoked"],
  ] as const) {
    const subscription = await response(status);
    assert.equal(subscription.status, expected);
    assert.equal(subscription.autoRenews, true);
  }
  assert.equal(
    (await response(1, { revocationDate: Date.now() })).status,
    "revoked",
  );
  await assert.rejects(response(9), { code: "APPLE_UNAVAILABLE" });
});

test("tells a purchase Apple does not list from a failure to ask", async () => {
  const failing = (error: Error) =>
    gateway(async () => {
      throw error;
    }).getSubscription("production", "100");
  for (const code of [
    APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND,
    APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND_RETRYABLE,
    APIError.TRANSACTION_ID_NOT_FOUND,
    APIError.ACCOUNT_NOT_FOUND,
  ])
    await assert.rejects(failing(new APIException(404, code)), {
      code: "APPLE_PURCHASE_NOT_FOUND",
    });
  await assert.rejects(
    gateway(async () => ({ data: [] })).getSubscription("production", "100"),
    { code: "APPLE_PURCHASE_NOT_FOUND" },
  );
  for (const error of [
    new APIException(404, APIError.APP_NOT_FOUND),
    new APIException(401),
    new APIException(500, APIError.GENERAL_INTERNAL),
    new Error("socket closed"),
  ])
    await assert.rejects(failing(error), { code: "APPLE_UNAVAILABLE" });
});

test("converts Apple's prices with each currency's own decimals", () => {
  assert.equal(toMinorUnits(9900, "USD"), 990);
  assert.equal(toMinorUnits(1_500_000, "JPY"), 1500);
  assert.equal(toMinorUnits(3_250, "KWD"), 3250);
  assert.equal(toMinorUnits(null, "USD"), null);
  assert.equal(toMinorUnits(9900, null), null);
});
