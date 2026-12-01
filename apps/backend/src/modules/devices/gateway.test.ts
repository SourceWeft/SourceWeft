import { EventEmitter } from "node:events";
import { beforeEach, expect, test, vi } from "vitest";

/**
 * The local-device WebSocket gateway refuses a suspended owner at the HTTP
 * upgrade (Issue #783): the device row stays with `revoked_at` null after
 * suspension, so this check is the only thing that keeps a suspended user's
 * computer — including one reconnecting during revocation — off the gateway.
 *
 * Everything the gateway touches is stubbed, so this runs with no PostgreSQL:
 * the device lookup, the suspension store, `tokenHash`, and the `ws` server
 * whose `handleUpgrade` (the gate to `serveDevice`) must NOT be called when the
 * owner is suspended or the lookup throws.
 */

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  isUserSuspended: vi.fn(),
  handleUpgrade: vi.fn(),
  wssClose: vi.fn(),
}));

vi.mock("ws", () => ({
  WebSocketServer: class {
    handleUpgrade = mocks.handleUpgrade;
    close = mocks.wssClose;
    constructor(_options?: unknown) {}
  },
  WebSocket: { OPEN: 1 },
}));
// Keep the real schema (many modules in the gateway's import graph read real
// table objects at load time) and override only the one device lookup the
// gateway performs at upgrade, so nothing touches a real database.
vi.mock("@sourceweft/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sourceweft/db")>();
  return {
    ...actual,
    db: {
      ...actual.db,
      query: {
        ...actual.db.query,
        localDevices: {
          ...actual.db.query.localDevices,
          findFirst: mocks.findFirst,
        },
      },
    },
  };
});
vi.mock("../user-suspension/store", () => ({
  isUserSuspended: mocks.isUserSuspended,
}));
vi.mock("./service", () => ({
  tokenHash: (value: string) => `hash:${value}`,
}));

import { attachLocalDeviceGateway } from "./gateway";

// A credential in the gateway's accepted shape: /^Bearer [A-Za-z0-9_-]{40,128}$/.
const TOKEN = "a".repeat(48);

/** Attach the gateway to a fake server and fire one valid upgrade. */
function fireUpgrade() {
  const server = new EventEmitter();
  attachLocalDeviceGateway(server as never);
  const socket = { destroy: vi.fn(), on: vi.fn() };
  const request = {
    url: "/v1/local-devices/socket",
    headers: { authorization: `Bearer ${TOKEN}` },
  };
  server.emit("upgrade", request, socket, Buffer.alloc(0));
  return { socket };
}

beforeEach(() => {
  mocks.findFirst.mockReset().mockResolvedValue({ id: "dev-1", userId: "u1" });
  mocks.isUserSuspended.mockReset();
  mocks.handleUpgrade.mockReset();
});

test("destroys the socket and never upgrades a suspended owner's device", async () => {
  mocks.isUserSuspended.mockResolvedValue(true);

  const { socket } = fireUpgrade();

  await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalled());
  // serveDevice runs only inside handleUpgrade's callback, so this proves it
  // never ran.
  expect(mocks.handleUpgrade).not.toHaveBeenCalled();
});

test("destroys the socket when the suspension lookup throws", async () => {
  mocks.isUserSuspended.mockRejectedValue(new Error("db down"));

  const { socket } = fireUpgrade();

  await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalled());
  expect(mocks.handleUpgrade).not.toHaveBeenCalled();
});

test("upgrades an unsuspended owner's device", async () => {
  mocks.isUserSuspended.mockResolvedValue(false);

  const { socket } = fireUpgrade();

  await vi.waitFor(() => expect(mocks.handleUpgrade).toHaveBeenCalled());
  expect(socket.destroy).not.toHaveBeenCalled();
  expect(mocks.isUserSuspended).toHaveBeenCalledWith("u1");
});
