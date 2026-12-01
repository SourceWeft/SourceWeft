import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { attachUpgradeRoutes } from "./upgrade";

/**
 * One `upgrade` listener routes by path. A browser gateway can share the server
 * with the local-device gateway without either destroying the other's sockets,
 * and an unknown path is still destroyed exactly once.
 */

function fakeServer() {
  return new EventEmitter();
}

function emitUpgrade(server: EventEmitter, url: string | undefined) {
  const socket = { destroy: vi.fn() };
  server.emit("upgrade", { url }, socket, Buffer.alloc(0));
  return socket;
}

test("routes a known path to its handler and leaves the socket alone", () => {
  const server = fakeServer();
  const local = vi.fn();
  const browser = vi.fn();
  attachUpgradeRoutes(server as never, {
    "/v1/local-devices/socket": local,
    "/v1/browser-devices/socket": browser,
  });

  const socket = emitUpgrade(server, "/v1/local-devices/socket");

  expect(local).toHaveBeenCalledTimes(1);
  expect(browser).not.toHaveBeenCalled();
  expect(socket.destroy).not.toHaveBeenCalled();
});

test("destroys an unknown path and routes to no handler", () => {
  const server = fakeServer();
  const local = vi.fn();
  attachUpgradeRoutes(server as never, { "/v1/local-devices/socket": local });

  const socket = emitUpgrade(server, "/v1/unknown");

  expect(socket.destroy).toHaveBeenCalledTimes(1);
  expect(local).not.toHaveBeenCalled();
});

test("matches on the path alone, ignoring any query string", () => {
  const server = fakeServer();
  const browser = vi.fn();
  attachUpgradeRoutes(server as never, {
    "/v1/browser-devices/socket": browser,
  });

  const socket = emitUpgrade(server, "/v1/browser-devices/socket?x=1");

  expect(browser).toHaveBeenCalledTimes(1);
  expect(socket.destroy).not.toHaveBeenCalled();
});

test("installs exactly one upgrade listener", () => {
  const server = fakeServer();
  attachUpgradeRoutes(server as never, { "/a": vi.fn() });
  expect(server.listenerCount("upgrade")).toBe(1);
});

test("destroys a request with no url", () => {
  const server = fakeServer();
  const handler = vi.fn();
  attachUpgradeRoutes(server as never, { "/a": handler });

  const socket = emitUpgrade(server, undefined);

  expect(socket.destroy).toHaveBeenCalledTimes(1);
  expect(handler).not.toHaveBeenCalled();
});
