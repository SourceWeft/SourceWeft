import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";

export type UpgradeHandler = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void;

/**
 * Install the one and only `upgrade` listener for the HTTP server and route
 * each WebSocket upgrade to the handler registered for its path.
 *
 * Every socket gateway (local devices, the browser extension) used to add its
 * own `upgrade` listener that called `socket.destroy()` for any path but its
 * own. Two such listeners on one server destroy each other's traffic, because
 * Node runs every `upgrade` listener. Routing through a single listener fixes
 * that: a path with no handler is destroyed exactly once, and a known path
 * reaches only its handler.
 */
export function attachUpgradeRoutes(
  server: HttpServer,
  routes: Record<string, UpgradeHandler>,
): void {
  server.on("upgrade", (request, socket, head) => {
    // Match on the path alone; a query string never selects a route.
    const path = (request.url ?? "").split("?", 1)[0];
    const handler = path ? routes[path] : undefined;
    if (!handler) {
      socket.destroy();
      return;
    }
    handler(request, socket, head);
  });
}
