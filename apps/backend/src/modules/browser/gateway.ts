import { randomUUID } from "node:crypto";
import { Redis, type RedisOptions } from "ioredis";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { browserDevices, browserInvocations, db } from "@sourceweft/db";
import {
  browserClientFrameSchema,
  type BrowserServerFrame,
} from "@sourceweft/contracts/browser";
import type { UpgradeHandler } from "../../api/upgrade";
import { config } from "../../shared/config";
import { logger } from "../../shared/logger";
import { connectionOptions } from "../../shared/redis-connection";
import { isUserSuspended } from "../user-suspension/store";
import { hashBrowserSecret } from "./pairing";
import {
  BROWSER_RUN_END_CHANNEL,
  closeBrowserConnection,
  expiredCallSettle,
  openBrowserConnection,
  recordBrowserResult,
} from "./calls";

export const BROWSER_SOCKET_PATH = "/v1/browser-devices/socket";

const HELLO_TIMEOUT_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 20_000;
const DISPATCH_INTERVAL_MS = 250;
/** Fits a 5 MB PNG screenshot carried as base64 in a result frame (~6.7 MB)
 * with headroom; a hello frame is a few hundred bytes. */
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
/** Before authentication only a small hello is allowed; a larger first frame
 * is refused without being parsed. */
const MAX_HELLO_BYTES = 4_096;

type Send = (frame: BrowserServerFrame) => void;

/** Live sockets on this replica, by device, for `run_end` fan-out. */
const liveConnections = new Map<string, Set<Send>>();

function registerConnection(deviceId: string, send: Send): () => void {
  let set = liveConnections.get(deviceId);
  if (!set) {
    set = new Set();
    liveConnections.set(deviceId, set);
  }
  set.add(send);
  return () => {
    const current = liveConnections.get(deviceId);
    if (current?.delete(send) && current.size === 0)
      liveConnections.delete(deviceId);
  };
}

/** One Redis subscriber per replica turns an `endBrowserRun` publish into a
 * `run_end` frame on the device's local socket, if this replica holds it. */
function startRunEndSubscriber(): Redis {
  const subscriber = new Redis(connectionOptions as RedisOptions);
  subscriber.on("error", (error: unknown) =>
    logger.warn("Browser run-end subscriber error", { error: String(error) }),
  );
  void subscriber.subscribe(BROWSER_RUN_END_CHANNEL).catch((error: unknown) =>
    logger.warn("Browser run-end subscribe failed", { error: String(error) }),
  );
  subscriber.on("message", (_channel: string, message: string) => {
    let payload: { deviceId?: unknown; threadId?: unknown };
    try {
      payload = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof payload.deviceId !== "string" || typeof payload.threadId !== "string")
      return;
    const set = liveConnections.get(payload.deviceId);
    if (!set) return;
    for (const send of set) {
      try {
        send({ type: "run_end", threadId: payload.threadId });
      } catch (error) {
        logger.warn("Browser run-end delivery failed", { error: String(error) });
      }
    }
  });
  return subscriber;
}

/** Parse the first frame as a small, valid `hello` and return its token. */
export function parseBrowserHello(bytes: RawData): { token: string } | null {
  const buffer = Array.isArray(bytes)
    ? Buffer.concat(bytes)
    : Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes);
  if (buffer.length > MAX_HELLO_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(buffer.toString());
  } catch {
    return null;
  }
  const parsed = browserClientFrameSchema.safeParse(raw);
  if (!parsed.success || parsed.data.type !== "hello") return null;
  return { token: parsed.data.token };
}

/** Resolve a hello token to its device, refusing a revoked device or a
 * suspended owner. Returns null for every failure; the caller never says which. */
export async function authenticateHello(
  token: string,
): Promise<{ id: string; userId: string } | null> {
  const device = await db.query.browserDevices.findFirst({
    where: and(
      eq(browserDevices.tokenHash, hashBrowserSecret(token)),
      isNull(browserDevices.revokedAt),
    ),
  });
  if (!device) return null;
  if (await isUserSuspended(device.userId)) return null;
  return { id: device.id, userId: device.userId };
}

/** One generic close for every authentication failure, so the socket never
 * reveals which check it failed. */
function closeUnauthorized(ws: WebSocket): void {
  ws.close(1008, "unauthorized");
}

export function createBrowserGatewayHandler(): {
  handler: UpgradeHandler;
  close: () => void;
} {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });
  const subscriber = startRunEndSubscriber();

  const handler: UpgradeHandler = (request, socket, head) => {
    const extensionId = config.auth.extensionId;
    // No configured extension means no trusted origin, so refuse every upgrade.
    // The token is not here yet (a browser socket cannot set Authorization), so
    // only the origin can be checked at the handshake.
    if (
      !extensionId ||
      request.headers.origin !== `chrome-extension://${extensionId}`
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      void serveBrowser(ws);
    });
  };

  return {
    handler,
    close: () => {
      wss.close();
      void subscriber.quit().catch(() => undefined);
    },
  };
}

/** Wait for the first frame to be a valid hello within the deadline, then
 * authenticate it, then serve the connection. */
async function serveBrowser(ws: WebSocket): Promise<void> {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    closeUnauthorized(ws);
  }, HELLO_TIMEOUT_MS);

  ws.once("message", (bytes: RawData) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    void (async () => {
      const hello = parseBrowserHello(bytes);
      if (!hello) {
        closeUnauthorized(ws);
        return;
      }
      const device = await authenticateHello(hello.token);
      if (!device) {
        closeUnauthorized(ws);
        return;
      }
      await runConnection(ws, device.id, device.userId);
    })().catch((error: unknown) => {
      logger.warn("Browser hello failed", { error: String(error) });
      closeUnauthorized(ws);
    });
  });
}

async function runConnection(
  ws: WebSocket,
  deviceId: string,
  userId: string,
): Promise<void> {
  const connectionId = randomUUID();
  const activeConnection = and(
    eq(browserDevices.id, deviceId),
    eq(browserDevices.connectionId, connectionId),
    isNull(browserDevices.revokedAt),
  );
  await openBrowserConnection(deviceId, connectionId);
  if (ws.readyState !== WebSocket.OPEN) {
    await closeBrowserConnection(deviceId, connectionId);
    return;
  }

  const send: Send = (frame) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };
  const unregister = registerConnection(deviceId, send);
  send({ type: "connected", deviceId, userId });

  // Last-writer-wins heartbeat; the live-connection guard keeps a replaced or
  // revoked connection from touching the row.
  const touch = () =>
    db
      .update(browserDevices)
      .set({ heartbeatAt: new Date() })
      .where(activeConnection)
      .returning({ id: browserDevices.id });

  const delivered = new Set<string>();

  ws.on("message", (bytes: RawData) => {
    void (async () => {
      const parsed = browserClientFrameSchema.safeParse(
        JSON.parse(bytes.toString()),
      );
      if (!parsed.success) {
        ws.close(1008, "Invalid browser message");
        return;
      }
      const frame = parsed.data;
      // `hello` is valid only as the first frame, handled above.
      if (frame.type === "hello") return;
      const [live] = await touch();
      if (!live) {
        ws.close(1008, "Connection replaced");
        return;
      }
      if (frame.type === "heartbeat") {
        send({ type: "heartbeat" });
        return;
      }
      if (frame.type === "accepted") {
        // Acknowledgement only; the call is already `accepted` from dispatch.
        return;
      }
      if (frame.type === "result") {
        await recordBrowserResult({ deviceId, userId }, frame);
      }
    })().catch((error: unknown) => {
      logger.warn("Browser reply failed", { deviceId, error: String(error) });
      ws.close(1011, "Browser reply failed");
    });
  });

  let busy = false;
  const dispatchTimer = setInterval(() => {
    if (busy || ws.readyState !== WebSocket.OPEN) return;
    busy = true;
    void dispatch(ws, { deviceId, connectionId, activeConnection }, delivered, send)
      .catch((error: unknown) =>
        logger.warn("Browser dispatch failed", {
          deviceId,
          error: String(error),
        }),
      )
      .finally(() => {
        busy = false;
      });
  }, DISPATCH_INTERVAL_MS);

  ws.on("close", () => {
    clearInterval(dispatchTimer);
    unregister();
    void closeBrowserConnection(deviceId, connectionId).catch((error: unknown) =>
      logger.warn("Browser connection cleanup failed", {
        deviceId,
        error: String(error),
      }),
    );
  });
}

async function dispatch(
  ws: WebSocket,
  conn: {
    deviceId: string;
    connectionId: string;
    activeConnection: ReturnType<typeof and>;
  },
  delivered: Set<string>,
  send: Send,
): Promise<void> {
  const [device] = await db
    .select()
    .from(browserDevices)
    .where(conn.activeConnection)
    .limit(1);
  if (
    !device ||
    !device.heartbeatAt ||
    Date.now() - device.heartbeatAt.getTime() > HEARTBEAT_TIMEOUT_MS
  ) {
    ws.close(1008, "Lease expired");
    return;
  }

  const calls = await db
    .select()
    .from(browserInvocations)
    .where(
      and(
        eq(browserInvocations.deviceId, conn.deviceId),
        inArray(browserInvocations.status, ["pending", "accepted"]),
      ),
    )
    .limit(30);

  const now = Date.now();
  for (const call of calls) {
    if (call.deadline.getTime() <= now) {
      // Timed out, or the caller brought the deadline forward on abort. Tell the
      // extension to stop, then settle race-free from the row's own status.
      send({ type: "cancel", id: call.id });
      await db
        .update(browserInvocations)
        .set({ ...expiredCallSettle, updatedAt: new Date() })
        .where(
          and(
            eq(browserInvocations.id, call.id),
            inArray(browserInvocations.status, ["pending", "accepted"]),
          ),
        );
      continue;
    }
    if (call.status === "accepted" || delivered.has(call.id)) continue;
    // Claim atomically, guarded by this exact connection still owning the
    // device, so only one dispatch ever sends a given call.
    const claimed = await db
      .update(browserInvocations)
      .set({ status: "accepted", updatedAt: new Date() })
      .where(
        and(
          eq(browserInvocations.id, call.id),
          eq(browserInvocations.status, "pending"),
          sql`exists (select 1 from ${browserDevices} where ${browserDevices.id} = ${conn.deviceId} and ${browserDevices.connectionId} = ${conn.connectionId})`,
        ),
      )
      .returning({ id: browserInvocations.id });
    if (!claimed.length || ws.readyState !== WebSocket.OPEN) continue;
    delivered.add(call.id);
    send({
      type: "call",
      id: call.id,
      threadId: call.threadId,
      action: call.action,
      args: call.args ?? {},
      deadline: call.deadline.getTime(),
    });
  }
}
