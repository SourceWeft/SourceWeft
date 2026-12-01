import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { browserDevices, browserInvocations, db } from "@sourceweft/db";
import {
  type BrowserAction,
  type BrowserClientFrame,
  type BrowserErrorCode,
} from "@sourceweft/contracts/browser";
import { redactUrlQuery } from "@sourceweft/contracts";
import { ApiError } from "../../api/response/api-response";
import { jobsRedisClient } from "../../shared/queue";
import { isUserSuspended } from "../user-suspension/store";
import { consumeBrowserResult, storeBrowserResult } from "./results";

/** A call waits at most this long for the extension before it times out. */
const CALL_TIMEOUT_MS = 180_000;
/** A browser is online while its connection kept a heartbeat this recent. */
const ONLINE_WINDOW_MS = 20_000;
const POLL_INTERVAL_MS = 150;

/** `endBrowserRun` fans out over Redis so it reaches whichever replica holds
 * the socket. The gateway subscribes; the publish uses the shared client. */
export const BROWSER_RUN_END_CHANNEL = "sourceweft:browser-run-end";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbOrTx = typeof db | DbTx;

/** The result frame body, as the gateway hands it on. */
type ResultFrame = Extract<BrowserClientFrame, { type: "result" }>;

/** Thrown by `browserCall` for every browser-execution outcome. A conflicting
 * call id is the one failure that is not a browser outcome; it is an
 * `ApiError`, because it means the caller reused an id for other parameters. */
export class BrowserCallError extends Error {
  constructor(
    readonly code: BrowserErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "BrowserCallError";
  }
}

/** Stable JSON for hashing: object keys sorted, arrays in order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Canonical SHA-256 of a call's args; stored once so a resent id can be
 * checked for a parameter conflict after `args` has been nulled. */
export function hashBrowserArgs(args: Record<string, unknown>): string {
  return createHash("sha256").update(canonical(args)).digest("hex");
}

export function isBrowserOnline(device: {
  connectionId: string | null;
  heartbeatAt: Date | null;
  revokedAt: Date | null;
}): boolean {
  return (
    !device.revokedAt &&
    !!device.connectionId &&
    !!device.heartbeatAt &&
    Date.now() - device.heartbeatAt.getTime() < ONLINE_WINDOW_MS
  );
}

/** Only a navigation records a URL, and only its scheme/host/path — never the
 * query or fragment, which can carry a token. */
function redactedUrl(
  action: BrowserAction,
  args: Record<string, unknown>,
): string | null {
  if (action === "navigate" && typeof args.url === "string") {
    return redactUrlQuery(args.url) || null;
  }
  return null;
}

/** Map a result frame to the terminal status the row takes. `ok` decides: a
 * successful frame is `succeeded` whatever its errorCode; a failed frame with
 * no code is `OUTCOME_UNKNOWN`. */
export function statusForBrowserResult(frame: {
  ok: boolean;
  errorCode?: BrowserErrorCode;
}): {
  status: "succeeded" | "failed" | "cancelled" | "outcome_unknown";
  errorCode: BrowserErrorCode | null;
} {
  if (frame.ok) return { status: "succeeded", errorCode: null };
  const code: BrowserErrorCode = frame.errorCode ?? "OUTCOME_UNKNOWN";
  if (code === "CANCELLED") return { status: "cancelled", errorCode: code };
  if (code === "OUTCOME_UNKNOWN")
    return { status: "outcome_unknown", errorCode: code };
  return { status: "failed", errorCode: code };
}

/**
 * Settle every still-open call for a device. A call that was never delivered
 * becomes `cancelled`; one already on the extension becomes `outcome_unknown`;
 * both drop their `args`. Used whenever a device's connection opens (topping the
 * old one), is lost, or the device is revoked. Nothing is ever replayed.
 */
export async function settleBrowserDeviceCalls(
  tx: DbOrTx,
  deviceId: string,
): Promise<void> {
  const now = new Date();
  await tx
    .update(browserInvocations)
    .set({
      status: "cancelled",
      errorCode: "CANCELLED",
      args: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(browserInvocations.deviceId, deviceId),
        eq(browserInvocations.status, "pending"),
      ),
    );
  await tx
    .update(browserInvocations)
    .set({
      status: "outcome_unknown",
      errorCode: "OUTCOME_UNKNOWN",
      args: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(browserInvocations.deviceId, deviceId),
        eq(browserInvocations.status, "accepted"),
      ),
    );
}

/**
 * Record a new connection for a device and settle the old connection's calls.
 * Locking the device row first serializes this against `closeBrowserConnection`
 * and against a call insert, so a new connection never inherits in-flight work.
 */
export async function openBrowserConnection(
  deviceId: string,
  connectionId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Never resurrect `connection_id` on a device revoked between hello and
    // here; a revoked row stays offline. The caller closes a socket that
    // matched no row rather than serving it.
    const claimed = await tx
      .update(browserDevices)
      .set({ connectionId, heartbeatAt: new Date() })
      .where(
        and(eq(browserDevices.id, deviceId), isNull(browserDevices.revokedAt)),
      )
      .returning({ id: browserDevices.id });
    await settleBrowserDeviceCalls(tx, deviceId);
    return claimed.length > 0;
  });
}

/** Clear a connection and settle its calls, but only if it still owns the row;
 * a connection already replaced by a newer one leaves the newer one alone. */
export async function closeBrowserConnection(
  deviceId: string,
  connectionId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const closed = await tx
      .update(browserDevices)
      .set({ connectionId: null, heartbeatAt: null })
      .where(
        and(
          eq(browserDevices.id, deviceId),
          eq(browserDevices.connectionId, connectionId),
        ),
      )
      .returning({ id: browserDevices.id });
    if (closed.length) await settleBrowserDeviceCalls(tx, deviceId);
  });
}

/**
 * Apply a result frame to its call. The body (page content, screenshot) goes
 * only to the one-time Redis key; the row keeps status and error code. The
 * update is gated on a non-terminal status scoped to the device, so a result
 * for a call that already timed out, was revoked, or belongs elsewhere is
 * ignored — and its body, if any, is dropped rather than left in Redis.
 */
export async function recordBrowserResult(
  scope: { deviceId: string; userId: string },
  frame: ResultFrame,
): Promise<void> {
  const target = and(
    eq(browserInvocations.id, frame.id),
    eq(browserInvocations.deviceId, scope.deviceId),
    inArray(browserInvocations.status, ["pending", "accepted"]),
  );
  if (frame.ok) {
    // Store before the status write so a caller that sees `succeeded` always
    // finds the body. The errorCode on a successful frame is ignored. If the
    // update settles nothing — the call already timed out, was revoked, or this
    // is a duplicate frame — the stored body is simply never read and its
    // 60-second TTL reclaims it; deleting it here would race a concurrent read.
    await storeBrowserResult(
      { userId: scope.userId, deviceId: scope.deviceId, invocationId: frame.id },
      frame.result ?? {},
    );
    await db
      .update(browserInvocations)
      .set({
        status: "succeeded",
        errorCode: null,
        args: null,
        updatedAt: new Date(),
      })
      .where(target);
    return;
  }
  const { status, errorCode } = statusForBrowserResult(frame);
  await db
    .update(browserInvocations)
    .set({ status, errorCode, args: null, updatedAt: new Date() })
    .where(target);
}

/**
 * Dispatch one browser action and wait for its result.
 *
 * The call id is the caller's. A second call with the same id and the same
 * device, thread, user, action and args rides the same invocation; one with the
 * same id but different parameters is a conflict (checked against a stored hash,
 * since `args` is nulled on settlement). The durable row carries only audit
 * fields; the result body travels through a one-time Redis key.
 */
export async function browserCall(input: {
  deviceId: string;
  userId: string;
  threadId: string;
  runId: string;
  id: string;
  action: BrowserAction;
  args: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<unknown> {
  // The device must be the caller's, unrevoked, and its owner not suspended.
  const device = await db.query.browserDevices.findFirst({
    where: and(
      eq(browserDevices.id, input.deviceId),
      eq(browserDevices.userId, input.userId),
      isNull(browserDevices.revokedAt),
    ),
  });
  if (!device)
    throw new BrowserCallError(
      "NOT_ALLOWED",
      "This browser is not available for this account.",
    );
  if (await isUserSuspended(input.userId))
    throw new BrowserCallError("NOT_ALLOWED", "This account is suspended.");
  if (!isBrowserOnline(device))
    throw new BrowserCallError("BROWSER_OFFLINE", "The browser is offline.");

  // Compare exactly what JSONB stores and the extension receives.
  const args = JSON.parse(JSON.stringify(input.args)) as Record<string, unknown>;
  const argsHash = hashBrowserArgs(args);
  const deadline = new Date(Date.now() + CALL_TIMEOUT_MS);

  await db.transaction(async (tx) => {
    // Lock the device so this insert cannot slip in after the connection it was
    // checked on has been replaced or closed.
    const [live] = await tx
      .select()
      .from(browserDevices)
      .where(eq(browserDevices.id, input.deviceId))
      .for("update");
    if (!live || !isBrowserOnline(live) || live.connectionId !== device.connectionId)
      throw new BrowserCallError(
        "BROWSER_OFFLINE",
        "The browser connection changed before dispatch.",
      );
    await tx
      .insert(browserInvocations)
      .values({
        id: input.id,
        deviceId: input.deviceId,
        userId: input.userId,
        threadId: input.threadId,
        runId: input.runId,
        action: input.action,
        args,
        argsHash,
        urlRedacted: redactedUrl(input.action, args),
        deadline,
      })
      .onConflictDoNothing();
  });

  const record = await db.query.browserInvocations.findFirst({
    where: eq(browserInvocations.id, input.id),
  });
  if (
    !record ||
    record.deviceId !== input.deviceId ||
    record.threadId !== input.threadId ||
    record.userId !== input.userId ||
    record.action !== input.action ||
    record.argsHash !== argsHash
  ) {
    throw new ApiError(
      409,
      "BROWSER_CALL_CONFLICT",
      "This call id is already in use for different parameters.",
    );
  }

  while (Date.now() < deadline.getTime() && !input.signal?.aborted) {
    const current = await db.query.browserInvocations.findFirst({
      where: eq(browserInvocations.id, input.id),
    });
    if (current && current.status !== "pending" && current.status !== "accepted")
      return settleCaller(input, current);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  if (input.signal?.aborted) {
    // Bring the deadline forward so the gateway's dispatch loop sends a `cancel`
    // to the extension and settles the row. The row leaves pending/accepted
    // there, which clears its args; nothing is settled twice.
    await db
      .update(browserInvocations)
      .set({ deadline: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(browserInvocations.id, input.id),
          inArray(browserInvocations.status, ["pending", "accepted"]),
        ),
      );
    throw new BrowserCallError("CANCELLED", "The call was cancelled.");
  }
  throw new BrowserCallError("TIMEOUT", "The browser did not answer in time.");
}

async function settleCaller(
  input: { userId: string; deviceId: string; id: string },
  row: { status: string; errorCode: BrowserErrorCode | null },
): Promise<unknown> {
  if (row.status === "succeeded") {
    const body = await consumeBrowserResult({
      userId: input.userId,
      deviceId: input.deviceId,
      invocationId: input.id,
    });
    if (body === null)
      throw new BrowserCallError(
        "RESULT_UNAVAILABLE",
        "The browser result is no longer available.",
      );
    return body;
  }
  if (row.status === "cancelled") throw new BrowserCallError("CANCELLED");
  if (row.status === "outcome_unknown")
    throw new BrowserCallError("OUTCOME_UNKNOWN");
  throw new BrowserCallError(row.errorCode ?? "OUTCOME_UNKNOWN");
}

/**
 * Tell the extension a run is over so it can clean up its tabs. Best effort and
 * cross-replica: it publishes to the gateway, which forwards `run_end` to the
 * device's live socket if it holds one. Delivers nothing durable and settles no
 * calls — a finished run has none in flight.
 */
export async function endBrowserRun(
  deviceId: string,
  threadId: string,
): Promise<void> {
  const redis = await jobsRedisClient();
  await redis.publish(
    BROWSER_RUN_END_CHANNEL,
    JSON.stringify({ deviceId, threadId }),
  );
}

/** Expired calls the dispatch loop settles, race-free: whatever the row's
 * current status, an accepted call is unknown, a pending one cancelled. */
export const expiredCallSettle = {
  status: sql`case when ${browserInvocations.status} = 'accepted' then 'outcome_unknown' else 'cancelled' end`,
  errorCode: sql`case when ${browserInvocations.status} = 'accepted' then 'OUTCOME_UNKNOWN' else 'CANCELLED' end`,
  args: null,
} as const;
