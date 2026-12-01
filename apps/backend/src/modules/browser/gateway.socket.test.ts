import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { attachUpgradeRoutes } from "../../api/upgrade";

/**
 * Real `ws` on an ephemeral localhost port, with Redis and the device lookup
 * mocked, so a genuinely oversized and a genuinely malformed pre-auth frame are
 * exercised against the server. Each would make the server's socket emit
 * `error`; without the gateway's `error` listener that is an uncaughtException
 * the process guards turn into an API exit. The assertions prove the socket is
 * closed and the server keeps serving.
 */

vi.hoisted(() => {
  process.env.AUTH_EXTENSION_ID = "abcdefghijklmnopqrstuvwxyzabcdef";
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

const findFirst = vi.hoisted(() => vi.fn());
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
          findFirst,
        },
      },
    },
  };
});

const {
  BROWSER_SOCKET_PATH,
  MAX_UNAUTHENTICATED_SOCKETS,
  createBrowserGatewayHandler,
  peekUnauthenticatedSockets,
} = await import("./gateway");

const EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef";

let server: Server;
let gateway: ReturnType<typeof createBrowserGatewayHandler>;
let url: string;
const clients: WebSocket[] = [];

beforeEach(async () => {
  findFirst.mockReset().mockResolvedValue(undefined);
  gateway = createBrowserGatewayHandler();
  server = createServer();
  attachUpgradeRoutes(server, { [BROWSER_SOCKET_PATH]: gateway.handler });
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
