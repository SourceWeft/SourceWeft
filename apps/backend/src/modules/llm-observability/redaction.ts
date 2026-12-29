import {
  redactPrivateToolResult,
  redactPrivatePromptBlocks,
} from "../../shared/model-gateway/private-prompt-blocks";
import { toJsonSafe } from "./serializers";

const SENSITIVE_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "password",
  "secret",
  "api-key",
  "api_key",
  "apikey",
  "api-key-encrypted",
  "api_key_encrypted",
  "apikeyencrypted",
  "access_token",
  "accesstoken",
  "refreshtoken",
  "refresh_token",
  "session-token",
  "session_token",
  "sessiontoken",
  "credential",
  "credentials",
  "x-api-key",
]);

export const REDACTED_VALUE = "[REDACTED]";

export function isSensitiveKey(key: string) {
  return SENSITIVE_KEYS.has(key.trim().toLowerCase());
}

/**
 * A private chat tool result carries a member's private text: the memory tools
 * echo long-term memory, `chat_search` / `chat_read` return text from the
 * member's other private chats, and the `browser_*` tools return page text,
 * URLs and titles from the member's own browser, as does `read_current_page`
 * for the page beside the side panel. Each result wears its own type marker.
 * The literals mirror the contracts constants (`MEMORY_TOOL_RESULT_TYPE`,
 * `CHAT_HISTORY_TOOL_RESULT_TYPE`, `BROWSER_TOOL_RESULT_TYPE`,
 * `CURRENT_PAGE_RESULT_TYPE`); the private-tool-markers test pins this set to
 * them.
 */
const PRIVATE_TOOL_RESULT_MARKERS: ReadonlySet<string> = new Set([
  "memory_tool_result",
  "chat_history_result",
  "browser_tool_result",
  "current_page_result",
]);

function privateToolResultMarker(
  value: Record<string, unknown>,
): string | undefined {
  return typeof value.type === "string" &&
    PRIVATE_TOOL_RESULT_MARKERS.has(value.type)
    ? value.type
    : undefined;
}

function redactInternal(value: unknown, parentKey?: string): unknown {
  if (parentKey && isSensitiveKey(parentKey)) {
    return REDACTED_VALUE;
  }

  const safe = toJsonSafe(value);
  // Every payload and metadata record passes here before it is serialized,
  // hashed or cut to a preview.
  if (typeof safe === "string") {
    return redactPrivateToolResult(redactPrivatePromptBlocks(safe));
  }
  if (!safe || typeof safe !== "object") {
    return safe;
  }

  if (Array.isArray(safe)) {
    return safe.map((item) => redactInternal(item));
  }

  // A private tool result (stored object, not only a tool-message string) is
  // replaced whole, keeping its own marker, so its private text never reaches
  // an admin-readable record.
  const marker = privateToolResultMarker(safe as Record<string, unknown>);
  if (marker) {
    return { type: marker, redacted: true };
  }

  return Object.fromEntries(
    Object.entries(safe as Record<string, unknown>).map(([key, item]) => [
      key,
      redactInternal(item, key),
    ]),
  );
}

export function redactValue(value: unknown): unknown {
  return redactInternal(value);
}

export function redactRecord(value: unknown): Record<string, unknown> | null {
  const redacted = redactValue(value);
  return redacted && typeof redacted === "object" && !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : null;
}

export function redactHeaders(
  headers: Record<string, unknown> | undefined | null,
): Record<string, unknown> | null {
  if (!headers) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      isSensitiveKey(key) ? REDACTED_VALUE : toJsonSafe(value),
    ]),
  );
}
