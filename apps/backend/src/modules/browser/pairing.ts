import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { browserDevices, browserPairings, db } from "@sourceweft/db";
import { ApiError } from "../../api/response/api-response";
import { isUserSuspended } from "../user-suspension/store";
import { settleBrowserDeviceCalls } from "./calls";

/**
 * Pairing the user's own browser extension with their account, and managing the
 * paired browsers (Issue #810). Only hashes of codes and tokens are stored.
 * Nothing here logs: codes, verifiers and tokens must stay out of logs.
 */

const PAIRING_TTL_MS = 120_000;
/** A browser is online while its gateway connection keeps sending heartbeats. */
export const BROWSER_ONLINE_WINDOW_MS = 20_000;

/** Online = a live gateway connection whose last heartbeat is within the window. */
export function isBrowserDeviceOnline(row: {
  connectionId: string | null;
  heartbeatAt: Date | null;
}): boolean {
  return (
    !!row.connectionId &&
    !!row.heartbeatAt &&
    Date.now() - row.heartbeatAt.getTime() < BROWSER_ONLINE_WINDOW_MS
  );
}

export const hashBrowserSecret = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const newSecret = () => randomBytes(32).toString("base64url");

/** A one-time code for a signed-in user's extension to claim. */
export async function createPairing(
  userId: string,
  input: { challenge: string; name: string },
): Promise<{ code: string }> {
  const code = newSecret();
  await db.insert(browserPairings).values({
    codeHash: hashBrowserSecret(code),
    userId,
    challenge: input.challenge,
    name: input.name,
    expiresAt: new Date(Date.now() + PAIRING_TTL_MS),
  });
  return { code };
}

/**
 * Trade a code and its PKCE verifier for the browser's credential. The caller
 * has no session, so these two values are all that is trusted.
 */
export async function claimPairing(input: {
  code: string;
  verifier: string;
}): Promise<{ id: string; userId: string; token: string }> {
  const device = await db.transaction(async (tx) => {
    // Deleting first makes the code single use, also between two claims at
    // once. A refusal returns instead of throwing, so the delete is committed
    // and a wrong verifier spends the code.
    const [pairing] = await tx
      .delete(browserPairings)
      .where(
        and(
          eq(browserPairings.codeHash, hashBrowserSecret(input.code)),
          gt(browserPairings.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!pairing || pairing.challenge !== hashBrowserSecret(input.verifier))
      return null;
    // A suspended user gets no new credential (Issue #783). A failing lookup
    // throws, which refuses rather than admits.
    if (await isUserSuspended(pairing.userId)) return null;
    const id = randomUUID();
    const token = newSecret();
    await tx.insert(browserDevices).values({
      id,
      userId: pairing.userId,
      name: pairing.name,
      tokenHash: hashBrowserSecret(token),
    });
    return { id, userId: pairing.userId, token };
  });
  // One answer for every refusal: it says nothing about which check failed.
  if (!device)
    throw new ApiError(
      401,
      "PAIRING_INVALID",
      "This pairing code is invalid or has expired.",
    );
  return device;
}

export async function listBrowserDevices(
  userId: string,
): Promise<
  Array<{ id: string; name: string; online: boolean; createdAt: Date }>
> {
  const rows = await db
    .select()
    .from(browserDevices)
    .where(
      and(eq(browserDevices.userId, userId), isNull(browserDevices.revokedAt)),
    )
    .orderBy(asc(browserDevices.createdAt));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    online: isBrowserDeviceOnline(row),
    createdAt: row.createdAt,
  }));
}

/**
 * Revoke one of the user's own browsers. Revoking it again succeeds and keeps
 * the first revocation time, so a retried account suspension does not fail.
 *
 * Revocation also settles the device's open calls in the same transaction, so a
 * browser can never be left with calls waiting on a credential it no longer
 * has: a pending call ends `cancelled`, one already on the extension ends
 * `outcome_unknown`, and both drop their args. This is the one revoke path, so
 * both a user's own revoke and an account suspension settle calls the same way.
 */
export async function revokeBrowserDevice(
  userId: string,
  deviceId: string,
): Promise<void> {
  const revoked = await db.transaction(async (tx) => {
    const rows = await tx
      .update(browserDevices)
      .set({
        revokedAt: sql`coalesce(${browserDevices.revokedAt}, now())`,
        connectionId: null,
      })
      .where(
        and(eq(browserDevices.id, deviceId), eq(browserDevices.userId, userId)),
      )
      .returning({ id: browserDevices.id });
    if (rows.length) await settleBrowserDeviceCalls(tx, deviceId);
    return rows;
  });
  if (revoked.length === 0)
    throw new ApiError(404, "BROWSER_DEVICE_NOT_FOUND", "Browser not found.");
}
