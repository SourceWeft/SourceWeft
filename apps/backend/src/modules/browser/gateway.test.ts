import { EventEmitter } from "node:events";
import { beforeEach, expect, test, vi } from "vitest";

/**
 * The browser gateway's authentication seams, with no PostgreSQL or Redis: the
 * `ws` server, the run-end subscriber, the device lookup and the suspension
 * store are all stubbed.
 *
 * - The handshake trusts only the configured extension's Origin; a browser
 *   socket cannot send Authorization, so the token waits for the first frame.
 * - The first frame must be a small, valid `hello`; anything else, a bad or
 *   revoked token, a suspended owner, or no frame within the deadline closes the
 *   socket with one generic reason that never says which check failed.
 */

const EXTENSION_ID = "abcdefghijklmnopqrstuvwxyzabcdef";
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

const mocks = vi.hoisted(() => {
  process.env.AUTH_EXTENSION_ID = "abcdefghijklmnopqrstuvwxyzabcdef";
  return {
    findFirst: vi.fn(),
    isUserSuspended: vi.fn(),
    handleUpgrade: vi.fn(),
    wssClose: vi.fn(),
  };
});

vi.mock("ws", () => ({
  WebSocketServer: class {
    handleUpgrade = mocks.handleUpgrade;
    close = mocks.wssClose;
    constructor(_options?: unknown) {}
  },
  WebSocket: { OPEN: 1 },
}));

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

vi.mock("./pairing", () => ({
  hashBrowserSecret: (value: string) => `hash:${value}`,
}));

import {
  authenticateHello,
  createBrowserGatewayHandler,
  parseBrowserHello,
} from "./gateway";

class FakeWs extends EventEmitter {
  readyState = 1;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
  });
  terminate = vi.fn(() => {
    this.readyState = 3;
  });
}

/** Fire the upgrade handler with a chosen Origin. */
function upgrade(origin?: string) {
  const { handler } = createBrowserGatewayHandler();
  const socket = { destroy: vi.fn() };
  handler(
    { headers: origin ? { origin } : {} } as never,
    socket as never,
    Buffer.alloc(0),
  );
  return socket;
}

beforeEach(() => {
  mocks.findFirst.mockReset();
  mocks.isUserSuspended.mockReset();
  mocks.handleUpgrade.mockReset();
});

test("destroys the socket when the Origin is not the configured extension", () => {
  const socket = upgrade("https://evil.example");
  expect(socket.destroy).toHaveBeenCalledTimes(1);
  expect(mocks.handleUpgrade).not.toHaveBeenCalled();
});

test("destroys the socket when there is no Origin", () => {
  const socket = upgrade(undefined);
  expect(socket.destroy).toHaveBeenCalledTimes(1);
  expect(mocks.handleUpgrade).not.toHaveBeenCalled();
});

test("upgrades a socket from the configured extension origin", () => {
  const socket = upgrade(EXTENSION_ORIGIN);
  expect(mocks.handleUpgrade).toHaveBeenCalledTimes(1);
  expect(socket.destroy).not.toHaveBeenCalled();
});

test("parses only a small, valid hello frame", () => {
  expect(
    parseBrowserHello(Buffer.from(JSON.stringify({ type: "hello", token: "tok" }))),
  ).toEqual({ token: "tok" });
  expect(
    parseBrowserHello(Buffer.from(JSON.stringify({ type: "heartbeat" }))),
  ).toBeNull();
  expect(parseBrowserHello(Buffer.from("not json"))).toBeNull();
  // A large first frame is refused without being parsed.
  expect(
    parseBrowserHello(
      Buffer.from(JSON.stringify({ type: "hello", token: "t".repeat(5000) })),
    ),
  ).toBeNull();
});

test("authenticates a live token and rejects an unknown one or a suspended owner", async () => {
  mocks.findFirst.mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockResolvedValue(false);
  expect(await authenticateHello("tok")).toEqual({ id: "dev-1", userId: "u1" });

  // An unknown or revoked token: the query filters `revoked_at is null`.
  mocks.findFirst.mockResolvedValue(undefined);
  expect(await authenticateHello("tok")).toBeNull();

  mocks.findFirst.mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockResolvedValue(true);
  expect(await authenticateHello("tok")).toBeNull();
});

test("closes the socket when no hello arrives within the deadline", () => {
  vi.useFakeTimers();
  try {
    const ws = new FakeWs();
    mocks.handleUpgrade.mockImplementation(
      (_req: unknown, _sock: unknown, _head: unknown, cb: (ws: FakeWs) => void) =>
        cb(ws),
    );
    upgrade(EXTENSION_ORIGIN);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    // A refusal terminates (drops the buffer at once), never a graceful close.
    expect(ws.terminate).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("closes the socket when the first frame is not a valid hello", async () => {
  const ws = new FakeWs();
  mocks.handleUpgrade.mockImplementation(
    (_req: unknown, _sock: unknown, _head: unknown, cb: (ws: FakeWs) => void) =>
      cb(ws),
  );
  upgrade(EXTENSION_ORIGIN);

  ws.emit("message", Buffer.from(JSON.stringify({ type: "heartbeat" })));

  await vi.waitFor(() => expect(ws.terminate).toHaveBeenCalled());
});
