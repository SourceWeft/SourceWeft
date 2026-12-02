/**
 * Which kind of model produced a turn, recorded on the USER message so the
 * automatic memory extractor can tell whether a conversation may be shown to a
 * platform model. The marker is sticky like `fromByok`: once a message has been
 * answered with a member's own key it stays BYOK, even if it is later
 * regenerated on the platform. A message with no marker predates the field and
 * counts as BYOK.
 */
export type LlmExecutionMode = "GLOBAL" | "BYOK";

export const LLM_EXECUTION_MODE_KEY = "llmExecutionMode";

/** The recorded mode; anything missing or unrecognised reads as BYOK. */
export function readLlmExecutionMode(metadata: unknown): LlmExecutionMode {
  if (metadata && typeof metadata === "object") {
    const value = (metadata as Record<string, unknown>)[LLM_EXECUTION_MODE_KEY];
    if (value === "GLOBAL") return "GLOBAL";
  }
  return "BYOK";
}

/** BYOK wins: a previous BYOK is never replaced by a later GLOBAL. */
export function mergeLlmExecutionMode(
  previous: LlmExecutionMode | undefined,
  current: LlmExecutionMode,
): LlmExecutionMode {
  return previous === "BYOK" || current === "BYOK" ? "BYOK" : "GLOBAL";
}

/**
 * Metadata with the marker merged in. `markerAbsentMeansByok` is for a message
 * that already exists: without a stored marker it is historic and stays BYOK.
 */
export function withLlmExecutionMode<T extends Record<string, unknown>>(
  metadata: T,
  current: LlmExecutionMode,
  markerAbsentMeansByok = false,
): T & { llmExecutionMode: LlmExecutionMode } {
  const stored = metadata[LLM_EXECUTION_MODE_KEY];
  const previous =
    stored === "GLOBAL" || stored === "BYOK"
      ? stored
      : markerAbsentMeansByok
        ? "BYOK"
        : undefined;
  return {
    ...metadata,
    llmExecutionMode: mergeLlmExecutionMode(previous, current),
  };
}
