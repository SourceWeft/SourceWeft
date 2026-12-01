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

const { BROWSER_SOCKET_PATH, createBrowserGatewayHandler } = await import(
  "./gateway"
);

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
  gateway.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function connect() {
  const client = new WebSocket(url, { origin: EXTENSION_ORIGIN });
  clients.push(client);
  return client;
}

const closedWithin = (client: WebSocket, ms: number) =>
  new Promise<void>((resolve, reject) => {
    client.once("close", () => resolve());
    client.once("error", () => resolve());
    const timer = setTimeout(() => reject(new Error("socket not closed")), ms);
    timer.unref();
  });

/** The server still accepts a fresh handshake, proving it did not exit. */
async function serverStillServes() {
  const probe = connect();
  await new Promise<void>((resolve, reject) => {
    probe.once("open", () => resolve());
    probe.once("error", (error) => reject(error));
    setTimeout(() => reject(new Error("no handshake")), 5_000).unref();
  });
  // An unknown token (findFirst → undefined) authenticates to nothing and the
  // server closes the socket — a clean reply, not a crash.
  probe.send(JSON.stringify({ type: "hello", token: "nope" }));
  await closedWithin(probe, 5_000);
}

test("an oversized pre-auth frame closes the socket and the server keeps serving", async () => {
  const client = connect();
  await new Promise<void>((resolve, reject) => {
    client.once("open", () => resolve());
    client.once("error", (error) => reject(error));
    setTimeout(() => reject(new Error("no handshake")), 5_000).unref();
  });
  // 9 MiB exceeds the 8 MiB server maxPayload.
  client.send(Buffer.alloc(9 * 1024 * 1024));
  await closedWithin(client, 10_000);
  await serverStillServes();
  expect(server.listening).toBe(true);
});

test("a malformed pre-auth frame closes the socket and the server keeps serving", async () => {
  const client = connect();
  await new Promise<void>((resolve, reject) => {
    client.once("open", () => resolve());
    client.once("error", (error) => reject(error));
    setTimeout(() => reject(new Error("no handshake")), 5_000).unref();
  });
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
