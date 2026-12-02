import type { AuditPayloadMode } from "./types";

/**
 * Features whose generation payloads must never be stored, even in preview.
 *
 * Dictation transcripts are the spoken words of the person dictating, and
 * memory extraction reads the private text of a member's chats; for both, only
 * duration/model/ids may be recorded, never the prompt, transcript or output.
 *
 * Kept in its own small module with no heavy imports so the policy can be
 * verified directly in a unit test (the sink itself pulls in the workspace and
 * config graph).
 */
export const METADATA_ONLY_FEATURES = new Set<string>([
  "chat.dictation",
  "memory.extraction",
]);

export function payloadModeForFeature(
  feature: string | null | undefined,
): AuditPayloadMode | undefined {
  return feature && METADATA_ONLY_FEATURES.has(feature)
    ? "metadata_only"
    : undefined;
}
