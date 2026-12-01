import { z } from "zod";

/**
 * Protocol between the backend browser gateway and the Chrome extension that
 * executes actions in the user's own browser (Issue #810).
 */
export const BROWSER_ACTIONS = [
  "tabs",
  "navigate",
  "read",
  "scroll",
  "wait",
  "screenshot",
  "handoff",
] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

export const BROWSER_ERROR_CODES = [
  "BROWSER_OFFLINE",
  "NOT_ALLOWED",
  "PERMISSION_TIMEOUT",
  "SITE_BLOCKED",
  "STALE_REF",
  "RESTRICTED_PAGE",
  "STOPPED_BY_USER",
  "HANDOFF_REQUIRED",
  "TIMEOUT",
  "CANCELLED",
  "RESULT_UNAVAILABLE",
  "OUTCOME_UNKNOWN",
] as const;
export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number];

/**
 * WebSocket close code the gateway sends only when the device credential itself
 * is dead. It is sent immediately only for a well-formed hello whose token
 * matches no live device (unknown, revoked, or a suspended owner), including a
 * revocation that lands between the hello and the connection opening. A live
 * socket whose device is revoked closes with 1008 and gets 4001 only when it
 * reconnects. The extension clears the stored credential and stops reconnecting
 * on this code; every other close (1006, 1008, 1011, a timeout) stays retryable
 * and looks like a transient drop. In the 4000–4999 application range.
 */
export const BROWSER_CLOSE_REVOKED = 4001;

const id = z.string().min(1).max(256);

// Unknown keys in frames are stripped, so a newer peer adding a field never
// makes an older one drop the connection.
export const browserClientFrameSchema = z.discriminatedUnion("type", [
  // A browser WebSocket cannot send an Authorization header, so the device
  // token travels in the first frame and never in the URL.
  z.object({ type: z.literal("hello"), token: z.string().min(1).max(512) }),
  z.object({ type: z.literal("heartbeat") }),
  z.object({ type: z.literal("accepted"), id }),
  z.object({
    type: z.literal("result"),
    id,
    ok: z.boolean(),
    result: z.record(z.string(), z.unknown()).optional(),
    errorCode: z.enum(BROWSER_ERROR_CODES).optional(),
  }),
]);
export type BrowserClientFrame = z.infer<typeof browserClientFrameSchema>;

export const browserServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("connected"), deviceId: id, userId: id }),
  z.object({ type: z.literal("heartbeat") }),
  z.object({
    type: z.literal("call"),
    id,
    threadId: id,
    action: z.enum(BROWSER_ACTIONS),
    args: z.record(z.string(), z.unknown()),
    /** Epoch milliseconds. */
    deadline: z.number().int(),
  }),
  z.object({ type: z.literal("cancel"), id }),
  z.object({ type: z.literal("run_end"), threadId: id }),
]);
export type BrowserServerFrame = z.infer<typeof browserServerFrameSchema>;

/**
 * Pairing is PKCE: the extension keeps a verifier (32 random bytes, base64url)
 * and sends the web app its challenge, the lowercase hex SHA-256 of that string.
 */
export const browserPairingRequestSchema = z.strictObject({
  challenge: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().trim().min(1).max(256),
});
export type CreateBrowserPairingRequest = z.infer<
  typeof browserPairingRequestSchema
>;
export type CreateBrowserPairingResponse = { redirectUrl: string };

// Deliberately loose on shape: any wrong verifier must reach the check that
// spends the code, not be turned away before it.
export const browserClaimRequestSchema = z.strictObject({
  code: z.string().min(1).max(128),
  verifier: z.string().min(1).max(128),
});
export type ClaimBrowserPairingRequest = z.infer<
  typeof browserClaimRequestSchema
>;
export type ClaimBrowserPairingResponse = {
  id: string;
  userId: string;
  token: string;
};

export type BrowserDevice = {
  id: string;
  name: string;
  online: boolean;
  /** ISO 8601. */
  createdAt: string;
};
export type ListBrowserDevicesResponse = { devices: BrowserDevice[] };

const tabId = z.number().int().nonnegative();

export const browserActionArgsSchemas = {
  tabs: z.strictObject({}),
  // Either a URL or a history direction, never both.
  navigate: z.union([
    z.strictObject({
      tabId: tabId.optional(),
      url: z.url({ protocol: /^https?$/ }).max(8192),
    }),
    z.strictObject({
      tabId: tabId.optional(),
      direction: z.enum(["back", "forward"]),
    }),
  ]),
  read: z.strictObject({ tabId, page: z.number().int().min(1) }),
  scroll: z.strictObject({
    tabId,
    ref: z.string().min(1).max(64).optional(),
    direction: z.enum(["up", "down"]),
  }),
  wait: z.strictObject({
    tabId,
    ms: z.number().int().min(0).max(10_000).optional(),
  }),
  screenshot: z.strictObject({ tabId }),
  handoff: z.strictObject({ tabId, reason: z.string().min(1).max(1000) }),
} satisfies Record<BrowserAction, z.ZodType>;
