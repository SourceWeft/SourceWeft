import {
  MEMORY_LIMITS,
  memoryContentLength,
  type MemoryScope,
} from "@sourceweft/contracts/memory";

/**
 * Memory limits are counted in characters (code points), not UTF-16 units, so a
 * save measures the same way everywhere whether the text holds astral
 * characters or not. The one counter lives in the contract so its cap and this
 * service's cap can never diverge.
 */
export { memoryContentLength };

/** A single memory may not exceed the per-item character cap. */
export function exceedsMemoryContentMax(content: string): boolean {
  return memoryContentLength(content) > MEMORY_LIMITS.contentMaxChars;
}

export type MemoryLimitDecision = { ok: true } | { ok: false; code: "LIMIT" };

/**
 * Whether a scope still has room for one more memory once `newLength`
 * characters are written. `existingLengths` are the character counts of the
 * live memories already in that scope, with the row being edited or restored
 * left out so it is not counted twice. The caller measures those lengths under
 * the per-user advisory lock, so two concurrent writers never both read room
 * that only one of them can take.
 */
export function evaluateMemoryLimit(input: {
  scope: MemoryScope;
  existingLengths: number[];
  newLength: number;
}): MemoryLimitDecision {
  const limit = MEMORY_LIMITS[input.scope];
  const itemsAfter = input.existingLengths.length + 1;
  const charsAfter =
    input.existingLengths.reduce((total, length) => total + length, 0) +
    input.newLength;
  if (itemsAfter > limit.maxItems) return { ok: false, code: "LIMIT" };
  if (charsAfter > limit.maxTotalChars) return { ok: false, code: "LIMIT" };
  return { ok: true };
}
