import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { attachUpgradeRoutes } from "../../api/upgrade";

/**
 * Real `ws` on an ephemeral localhost port, with Redis, the device lookup, the
 * suspension store and the connection-open step mocked, so each pre-auth socket
 * path is driven against the actual server:
 * - an oversized or malformed frame makes the server socket emit `error`; the
 *   gateway must terminate it (1006) and free its slot, not leave a buffered
 *   frame with the slot already released;
 * - a dead credential (unknown/revoked token, suspended owner, or a device
 *   revoked between hello and open) closes with 4001 so the extension stops
 *   reconnecting; every other refusal stays retryable (1006);
 * - the unauthenticated-socket cap holds and a freed slot is reused.
 */

const mocks = vi.hoisted(() => {
  process.env.AUTH_EXTENSION_ID = "abcdefghijklmnopqrstuvwxyzabcdef";
  return {
    findFirst: vi.fn(),
    isUserSuspended: vi.fn(),
    openBrowserConnection: vi.fn(),
  };
});

vi.mock("ioredis", () => ({
  Redis: class {
    on() {
      return this;
    }
    subscribe() {
      return Promise.resolve();
    }
    quit() {
      return Promise.resolve();
    }
  },
}));

vi.mock("@sourceweft/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sourceweft/db")>();
  return {
    ...actual,
    db: {
      ...actual.db,
      query: {
        ...actual.db.query,
        browserDevices: {
          ...actual.db.query.browserDevices,
          findFirst: mocks.findFirst,
        },
      },
    },
  };
});

vi.mock("../user-suspension/store", () => ({
  isUserSuspended: mocks.isUserSuspended,
}));

// Stub the call-state module: these tests never reach a real dispatch, and
// controlling openBrowserConnection lets a device be "revoked between hello and
// open". The other exports are present so loading the gateway succeeds.
vi.mock("./calls", () => ({
  BROWSER_RUN_END_CHANNEL: "sourceweft:browser-run-end",
  openBrowserConnection: mocks.openBrowserConnection,
  closeBrowserConnection: vi.fn().mockResolvedValue(undefined),
  recordBrowserResult: vi.fn().mockResolvedValue(undefined),
  expiredCallSettle: { status: "cancelled", errorCode: "CANCELLED", args: null },
}));

const {
  BROWSER_SOCKET_PATH,
  MAX_UNAUTHENTICATED_SOCKETS,
  createBrowserGatewayHandler,
  peekUnauthenticatedSockets,
} = await import("./gateway");
const { BROWSER_CLOSE_REVOKED } = await import("@sourceweft/contracts/browser");
const { logger } = await import("../../shared/logger");

const EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef";

let server: Server;
let gateway: ReturnType<typeof createBrowserGatewayHandler>;
let url: string;
const clients: WebSocket[] = [];
/** The server-side socket of the most recent upgrade, captured as it is routed
 * to the gateway. It is the exact `net.Socket` ws hands to `handleUpgrade`, so
 * `terminate()` destroying it is observable here as `destroyed === true` — a
 * direct, timing-free witness to the server tearing the connection down. */
let lastServerSocket: Duplex | undefined;

beforeEach(async () => {
  mocks.findFirst.mockReset().mockResolvedValue(undefined);
  mocks.isUserSuspended.mockReset().mockResolvedValue(false);
  mocks.openBrowserConnection.mockReset().mockResolvedValue(true);
  lastServerSocket = undefined;
  gateway = createBrowserGatewayHandler();
  server = createServer();
  attachUpgradeRoutes(server, {
    [BROWSER_SOCKET_PATH]: (request, socket, head) => {
      lastServerSocket = socket;
      gateway.handler(request, socket, head);
    },
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  url = `ws://127.0.0.1:${port}${BROWSER_SOCKET_PATH}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  // The slot counter is module-global, so drain it before the next test.
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
  gateway.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function connect() {
  const client = new WebSocket(url, { origin: EXTENSION_ORIGIN });
  clients.push(client);
  return client;
}

const opened = (client: WebSocket, ms = 5_000) =>
  new Promise<void>((resolve, reject) => {
    client.once("open", () => resolve());
    client.once("error", (error) => reject(error));
    setTimeout(() => reject(new Error("no handshake")), ms).unref();
  });

const closedWithin = (client: WebSocket, ms: number) =>
  new Promise<{ code: number }>((resolve, reject) => {
    client.once("close", (code: number) => resolve({ code }));
    client.once("error", () => resolve({ code: 1006 }));
    const timer = setTimeout(() => reject(new Error("socket not closed")), ms);
    timer.unref();
  });

/** A connection whose handshake the server refuses never opens. */
const refusedHandshake = (client: WebSocket, ms = 5_000) =>
  new Promise<void>((resolve, reject) => {
    client.once("open", () => reject(new Error("unexpected open")));
    client.once("error", () => resolve());
    client.once("close", () => resolve());
    setTimeout(() => reject(new Error("no refusal")), ms).unref();
  });

/** The server still accepts a fresh handshake, proving it did not exit. */
async function serverStillServes() {
  const probe = connect();
  await opened(probe);
  // An unknown token (findFirst → undefined) authenticates to nothing and the
  // server tears the socket down — a reply, not a crash.
  probe.send(JSON.stringify({ type: "hello", token: "nope" }));
  await closedWithin(probe, 5_000);
}

test("an oversized pre-auth frame closes the socket and the server keeps serving", async () => {
  const client = connect();
  await opened(client);
  // 9 MiB exceeds the 8 MiB server maxPayload.
  client.send(Buffer.alloc(9 * 1024 * 1024));
  await closedWithin(client, 10_000);
  await serverStillServes();
  expect(server.listening).toBe(true);
});

test("a malformed pre-auth frame closes the socket and the server keeps serving", async () => {
  const client = connect();
  await opened(client);
  // Write a raw, unmasked text frame straight to the socket. A client frame
  // that is not masked is a protocol error the server's ws rejects with
  // `error`. Reaching into the underlying socket is the only way to send a
  // deliberately malformed frame.
  const raw = (client as unknown as { _socket: NodeJS.WritableStream })._socket;
  raw.write(Buffer.from([0x81, 0x01, 0x41]));
  await closedWithin(client, 10_000);
  await serverStillServes();
  expect(server.listening).toBe(true);
});

test("a refused client that keeps sending is terminated, not left in a close handshake", async () => {
  const client = connect();
  await opened(client);
  // A non-hello first frame is refused. Keep writing afterwards, ignoring any
  // close: terminate() has already dropped the TCP socket, so the client sees
  // an abnormal 1006 close, not a graceful 1008 the peer could stall.
  client.send(JSON.stringify({ type: "heartbeat" }));
  const result = closedWithin(client, 5_000);
  const raw = (client as unknown as { _socket: NodeJS.WritableStream })._socket;
  for (let i = 0; i < 3; i += 1) raw.write(Buffer.alloc(1024));
  expect((await result).code).toBe(1006);
  // The slot is freed by the teardown, not held by a pending close.
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
});

test("the cap refuses the next unauthenticated socket and reuses a freed slot", async () => {
  // Fill every slot with clients that upgrade but never send a hello.
  const holders = Array.from({ length: MAX_UNAUTHENTICATED_SOCKETS }, connect);
  await Promise.all(holders.map((client) => opened(client)));
  expect(peekUnauthenticatedSockets()).toBe(MAX_UNAUTHENTICATED_SOCKETS);

  // One more is refused at the handshake: its socket is destroyed, no open.
  await refusedHandshake(connect());
  expect(peekUnauthenticatedSockets()).toBe(MAX_UNAUTHENTICATED_SOCKETS);

  // Free one slot (a refused hello terminates and releases it).
  holders[0]!.send(JSON.stringify({ type: "heartbeat" }));
  await closedWithin(holders[0]!, 5_000);
  await vi.waitFor(() =>
    expect(peekUnauthenticatedSockets()).toBe(MAX_UNAUTHENTICATED_SOCKETS - 1),
  );

  // The freed slot admits a new socket.
  await opened(connect());
  expect(peekUnauthenticatedSockets()).toBe(MAX_UNAUTHENTICATED_SOCKETS);
});

test("an error on an unauthenticated socket destroys the server socket and frees its slot even if the client never answers the close", async () => {
  const client = connect();
  await opened(client);
  const serverSocket = lastServerSocket!;
  // Model a client that never answers the close handshake: stop reading on its
  // underlying socket, so it never sees the server's close frame and never
  // replies. (The write side is untouched, so the oversized frame still goes.)
  const clientSocket = (client as unknown as { _socket: Duplex })._socket;
  clientSocket.pause();
  // A 9 MiB frame exceeds maxPayload. ws reacts to that by queueing its own
  // close frame (1009) and *then* emitting `error`, so the close code the client
  // would observe is a race between that frame and the socket teardown and says
  // nothing about the server. The property that matters is server-side: the
  // error handler must `terminate()` the socket — destroying it and dropping the
  // buffered frame — before it frees the slot, even when the peer stalls the
  // close handshake forever.
  client.send(Buffer.alloc(9 * 1024 * 1024));
  // The error handler runs `terminate(); release()` in that order, so the
  // instant the slot count falls to 0 the server socket is already destroyed
  // and its buffer dropped. A graceful close() instead frees the slot while the
  // socket lingers half-closed (buffer retained) through the stalled handshake —
  // here until the 5 s hello timeout, in production up to the 30 s close timer.
  // Asserting `destroyed` at the moment the slot frees witnesses that ordering
  // without racing a timeout, and fails if the handler stops terminating.
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
  expect(serverSocket.destroyed).toBe(true);
});

test("a hello whose token matches no live device closes with 4001", async () => {
  mocks.findFirst.mockResolvedValue(undefined); // unknown or revoked token
  const client = connect();
  await opened(client);
  client.send(JSON.stringify({ type: "hello", token: "dead-token" }));
  expect((await closedWithin(client, 5_000)).code).toBe(BROWSER_CLOSE_REVOKED);
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
});

test("a suspended owner's hello closes with 4001", async () => {
  mocks.findFirst.mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockResolvedValue(true);
  const client = connect();
  await opened(client);
  client.send(JSON.stringify({ type: "hello", token: "a-token" }));
  expect((await closedWithin(client, 5_000)).code).toBe(BROWSER_CLOSE_REVOKED);
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
});

test("a device revoked between hello and open closes an authenticated socket with 4001", async () => {
  mocks.findFirst.mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockResolvedValue(false);
  mocks.openBrowserConnection.mockResolvedValue(false); // revoked before open
  const client = connect();
  await opened(client);
  client.send(JSON.stringify({ type: "hello", token: "a-token" }));
  expect((await closedWithin(client, 5_000)).code).toBe(BROWSER_CLOSE_REVOKED);
  // The slot was already freed at authentication, before the open attempt.
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
});

test("a malformed first frame stays retryable — 1006, never 4001", async () => {
  const client = connect();
  await opened(client);
  // A valid frame that is not a hello: a transient refusal, not a dead
  // credential, so the extension should retry rather than clear its token.
  client.send(JSON.stringify({ type: "heartbeat" }));
  const { code } = await closedWithin(client, 5_000);
  expect(code).toBe(1006);
  expect(code).not.toBe(BROWSER_CLOSE_REVOKED);
});

test("a database error while opening the connection closes 1011, not a dead credential", async () => {
  mocks.findFirst.mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockResolvedValue(false);
  // A failure after authentication is a server error, not an auth failure: the
  // credential is good, so it must stay retryable (1011), never 4001.
  mocks.openBrowserConnection.mockRejectedValue(new Error("db down"));
  const client = connect();
  await opened(client);
  client.send(JSON.stringify({ type: "hello", token: "a-token" }));
  const { code } = await closedWithin(client, 5_000);
  expect(code).toBe(1011);
  expect(code).not.toBe(BROWSER_CLOSE_REVOKED);
  await vi.waitFor(() => expect(peekUnauthenticatedSockets()).toBe(0));
});

test("a failed token lookup is logged without the error message or its params", async () => {
  // A database error message carries the query parameters, here the token hash.
  const message = "Failed query: select ... params: 0123abcd-token-hash";
  mocks.findFirst.mockRejectedValue(
    Object.assign(new Error(message), {
      cause: Object.assign(new Error(message), { code: "57P01" }),
    }),
  );
  const warn = vi.spyOn(logger, "warn");
  try {
    const client = connect();
    await opened(client);
    client.send(JSON.stringify({ type: "hello", token: "a-token" }));
    expect((await closedWithin(client, 5_000)).code).toBe(1006);
    expect(warn).toHaveBeenCalledWith("Browser authentication failed", {
      errorName: "Error",
      errorCode: "57P01",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("token-hash");
  } finally {
    warn.mockRestore();
  }
});
