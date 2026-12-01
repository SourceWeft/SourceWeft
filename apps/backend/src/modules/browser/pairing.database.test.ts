import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, test } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";

let schema: typeof import("@sourceweft/db");
let pairing: typeof import("./pairing");
let suspension: typeof import("../user-suspension/store");
let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
const original = process.env.DATABASE_URL;

beforeAll(async () => {
  isolated = await createIsolatedTestDatabase("browser_pairing");
  process.env.DATABASE_URL = isolated.url;
  schema = await import("@sourceweft/db");
  pairing = await import("./pairing");
  suspension = await import("../user-suspension/store");
}, 120_000);

afterAll(async () => {
  if (schema) await schema.database.end();
  if (isolated) await isolated.close();
  if (original === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original;
});

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const refused = { statusCode: 401, code: "PAIRING_INVALID" };

async function start(userId: string = randomUUID()) {
  const verifier = randomBytes(32).toString("base64url");
  const { code } = await pairing.createPairing(userId, {
    challenge: sha256(verifier),
    name: "Work laptop",
  });
  return { userId, code, verifier };
}

const devicesOf = (userId: string) =>
  schema.db
    .select()
    .from(schema.browserDevices)
    .where(eq(schema.browserDevices.userId, userId));

test("code and token are stored only as hashes", async () => {
  const { userId, code, verifier } = await start();
  const [row] = await schema.db
    .select()
    .from(schema.browserPairings)
    .where(eq(schema.browserPairings.userId, userId));
  assert.equal(row!.codeHash, sha256(code));
  const device = await pairing.claimPairing({ code, verifier });
  assert.equal(device.userId, userId);
  const [stored] = await devicesOf(userId);
  assert.equal(stored!.tokenHash, sha256(device.token));
});

test("a wrong verifier gets no credential and burns the code", async () => {
  const { userId, code, verifier } = await start();
  await assert.rejects(
    pairing.claimPairing({ code, verifier: "w".repeat(43) }),
    refused,
  );
  await assert.rejects(pairing.claimPairing({ code, verifier }), refused);
  assert.equal((await devicesOf(userId)).length, 0);
});

test("an expired or used code is refused with 401", async () => {
  const expired = await start();
  await schema.db
    .update(schema.browserPairings)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.browserPairings.codeHash, sha256(expired.code)));
  await assert.rejects(pairing.claimPairing(expired), refused);

  const used = await start();
  await pairing.claimPairing(used);
  await assert.rejects(pairing.claimPairing(used), refused);
  assert.equal((await devicesOf(used.userId)).length, 1);
});

test("two claims of one code at once yield one credential", async () => {
  const attempt = await start();
  const results = await Promise.allSettled([
    pairing.claimPairing(attempt),
    pairing.claimPairing(attempt),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await devicesOf(attempt.userId)).length, 1);
});

test("a suspended user cannot claim", async () => {
  const attempt = await start();
  await suspension.suspensionRecord({
    actorUserId: "admin",
    targetUserId: attempt.userId,
    reason: "test",
  });
  await assert.rejects(pairing.claimPairing(attempt), refused);
  assert.equal((await devicesOf(attempt.userId)).length, 0);
});

test("only the owner can list or revoke a browser", async () => {
  const attempt = await start();
  const { id, userId } = await pairing.claimPairing(attempt);
  assert.deepEqual(await pairing.listBrowserDevices("someone-else"), []);
  await assert.rejects(pairing.revokeBrowserDevice("someone-else", id), {
    statusCode: 404,
    code: "BROWSER_DEVICE_NOT_FOUND",
  });
  const [listed] = await pairing.listBrowserDevices(userId);
  assert.equal(listed!.id, id);
  assert.equal(listed!.online, false);

  await schema.db
    .update(schema.browserDevices)
    .set({ connectionId: "c", heartbeatAt: new Date() })
    .where(eq(schema.browserDevices.id, id));
  assert.equal((await pairing.listBrowserDevices(userId))[0]!.online, true);

  await pairing.revokeBrowserDevice(userId, id);
  const [revoked] = await devicesOf(userId);
  assert.ok(revoked!.revokedAt);
  assert.equal(revoked!.connectionId, null);
  assert.deepEqual(await pairing.listBrowserDevices(userId), []);

  // Revoking again succeeds and keeps the first revocation time.
  await pairing.revokeBrowserDevice(userId, id);
  const [again] = await devicesOf(userId);
  assert.equal(again!.revokedAt!.getTime(), revoked!.revokedAt!.getTime());
});
