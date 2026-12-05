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

/**
 * The agent-facing tool names (Task 8 defines the tools; this is the one place
 * the name strings live, so the tool definitions, the private-tool redaction,
 * and the web tool cards cannot drift apart). One per {@link BrowserAction},
 * prefixed `browser_`.
 */
export const BROWSER_TABS_TOOL_NAME = "browser_tabs" as const;
export const BROWSER_NAVIGATE_TOOL_NAME = "browser_navigate" as const;
export const BROWSER_READ_TOOL_NAME = "browser_read" as const;
export const BROWSER_SCROLL_TOOL_NAME = "browser_scroll" as const;
export const BROWSER_WAIT_TOOL_NAME = "browser_wait" as const;
export const BROWSER_SCREENSHOT_TOOL_NAME = "browser_screenshot" as const;
export const BROWSER_HANDOFF_TOOL_NAME = "browser_handoff" as const;

export const BROWSER_TOOL_NAMES = [
  BROWSER_TABS_TOOL_NAME,
  BROWSER_NAVIGATE_TOOL_NAME,
  BROWSER_READ_TOOL_NAME,
  BROWSER_SCROLL_TOOL_NAME,
  BROWSER_WAIT_TOOL_NAME,
  BROWSER_SCREENSHOT_TOOL_NAME,
  BROWSER_HANDOFF_TOOL_NAME,
] as const;
export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

/**
 * Marks every browser tool result. Like the memory and chat-history result
 * types, this one literal lets every observability writer and the non-creator
 * view key on it to redact. A browser tool result a tool returns to the model
 * is `JSON.stringify`-d from an object whose first key is `type` set to this
 * literal, so the anchored prefix check in `private-tool-redaction` recognizes
 * it even when the serialized string carries no tool name of its own.
 *
 * Task 8 wraps the page text a `browser_read` returns in a
 * `<browser_page url="…" title="…">…</browser_page>` block that lives inside a
 * field of that object (e.g. `{ "type": "browser_tool_result", "ok": true,
 * "action": "read", "content": "<browser_page …>…</browser_page>" }`); the whole
 * object is replaced by `{ "type": "browser_tool_result", "redacted": true }`
 * for a non-creator, so neither the block nor the URL/title ever crosses.
 *
 * Keep the literal in sync with the copy in
 * `packages/model-gateway/src/observe/redact.ts`, which cannot import contracts.
 */
export const BROWSER_TOOL_RESULT_TYPE = "browser_tool_result" as const;

/** Set the browser a chat uses, or clear it with `deviceId: null`. */
export const setThreadBrowserRequestSchema = z.strictObject({
  deviceId: id.nullable(),
});
export type SetThreadBrowserRequest = z.infer<
  typeof setThreadBrowserRequestSchema
>;

/** The browser a chat is bound to, as its creator sees it. */
export type ThreadBrowserBinding = {
  deviceId: string;
  name: string;
  online: boolean;
};
export type GetThreadBrowserResponse = { browser: ThreadBrowserBinding | null };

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

/**
 * The model-facing input schema for `browser_navigate`. Every agent tool's
 * input schema must be an object at its root, but the wire `navigate` args are
 * a top-level `z.union` (URL XOR history direction) that several providers
 * reject as a tool schema. So the model sees one object — an optional `tabId`,
 * an optional `url`, and an optional `direction` — refined to require exactly
 * one of `url` / `direction`. {@link toBrowserNavigateWireArgs} folds it back
 * into the wire union before it reaches the gateway.
 */
export const browserNavigateModelArgsSchema = z
  .strictObject({
    tabId: tabId.optional(),
    url: z.url({ protocol: /^https?$/ }).max(8192).optional(),
    direction: z.enum(["back", "forward"]).optional(),
  })
  .refine(
    (value) => (value.url === undefined) !== (value.direction === undefined),
    {
      message: "Provide exactly one of url or direction.",
    },
  );
export type BrowserNavigateModelArgs = z.infer<
  typeof browserNavigateModelArgsSchema
>;

/**
 * Fold the model's object-root navigate args into the wire union the gateway
 * expects. Assumes the value already passed
 * {@link browserNavigateModelArgsSchema} (exactly one of url / direction set).
 */
export function toBrowserNavigateWireArgs(
  value: BrowserNavigateModelArgs,
): Record<string, unknown> {
  if (value.url !== undefined) {
    return value.tabId === undefined
      ? { url: value.url }
      : { tabId: value.tabId, url: value.url };
  }
  return value.tabId === undefined
    ? { direction: value.direction }
    : { tabId: value.tabId, direction: value.direction };
}
