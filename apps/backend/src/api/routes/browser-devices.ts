import {
  browserClaimRequestSchema,
  browserPairingRequestSchema,
  setThreadBrowserRequestSchema,
} from "@sourceweft/contracts/browser";
import type { Context, Hono } from "hono";
import { getThreadBrowser, setThreadBrowser } from "../../modules/browser/binding";
import {
  claimPairing,
  createPairing,
  listBrowserDevices,
  revokeBrowserDevice,
} from "../../modules/browser/pairing";
import { config } from "../../shared/config";
import { requireSession } from "../middleware/auth-session";
import { ApiError, ApiResponse } from "../response/api-response";

/** Pairing exists only for the configured extension. */
function requireExtensionId() {
  const extensionId = config.auth.extensionId;
  if (!extensionId) throw ApiError.notFound();
  return extensionId;
}

/**
 * CORS reflects every extension origin and `/v1` has no CSRF check, so creating
 * a pairing is accepted only from a page of the web app itself.
 */
function requireWebOrigin(c: Context) {
  if (c.req.header("Origin") !== new URL(config.auth.webBaseUrl).origin)
    throw ApiError.forbidden();
}

async function requireUserId(c: Context) {
  const session = await requireSession(c);
  if (!session) throw ApiError.unauthorized();
  return session.user.id;
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    // The parser's own message quotes the body, which can hold a code.
    throw ApiError.invalidJson();
  }
}

export function registerBrowserDeviceRoutes(app: Hono) {
  app.post("/v1/browser-devices/pairings", async (c) => {
    c.header("Cache-Control", "no-store");
    const extensionId = requireExtensionId();
    requireWebOrigin(c);
    const userId = await requireUserId(c);
    const input = browserPairingRequestSchema.parse(await readJson(c));
    const { code } = await createPairing(userId, input);
    // Built here only: nothing in the request can choose where the code goes.
    const redirect = new URL(
      `https://${extensionId}.chromiumapp.org/browser-pair`,
    );
    redirect.searchParams.set("code", code);
    return ApiResponse.success(c, { redirectUrl: redirect.toString() });
  });

  // No session: the extension proves itself with the code and its verifier.
  app.post("/v1/browser-devices/claim", async (c) => {
    c.header("Cache-Control", "no-store");
    requireExtensionId();
    const input = browserClaimRequestSchema.parse(await readJson(c));
    return ApiResponse.success(c, await claimPairing(input));
  });

  app.get("/v1/browser-devices", async (c) => {
    c.header("Cache-Control", "no-store");
    const userId = await requireUserId(c);
    return ApiResponse.success(c, {
      devices: await listBrowserDevices(userId),
    });
  });

  app.delete("/v1/browser-devices/:deviceId", async (c) => {
    const userId = await requireUserId(c);
    await revokeBrowserDevice(userId, c.req.param("deviceId"));
    return ApiResponse.success(c, { revoked: true });
  });

  // The browser a chat uses. Only the chat's creator reads or sets it; the
  // service refuses a non-creator, a shared or public-link chat, a sub-agent
  // or host-owned conversation, and a device that is not the caller's own.
  app.get("/v1/browser-devices/threads/:threadId", async (c) => {
    c.header("Cache-Control", "no-store");
    const userId = await requireUserId(c);
    const browser = await getThreadBrowser(userId, c.req.param("threadId"));
    return ApiResponse.success(c, { browser });
  });

  app.put("/v1/browser-devices/threads/:threadId", async (c) => {
    c.header("Cache-Control", "no-store");
    const userId = await requireUserId(c);
    const threadId = c.req.param("threadId");
    const input = setThreadBrowserRequestSchema.parse(await readJson(c));
    await setThreadBrowser(userId, threadId, input.deviceId);
    const browser = await getThreadBrowser(userId, threadId);
    return ApiResponse.success(c, { browser });
  });
}
