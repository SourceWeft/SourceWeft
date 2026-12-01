/**
 * Canonical form of a memory's text, used to decide whether a save repeats what
 * is already stored. Two inputs that differ only in Unicode form, case, runs of
 * whitespace, or trailing punctuation normalize to the same string and so count
 * as the same memory. This is a comparison key, not what is shown: the stored
 * content keeps its original casing and spacing.
 */
export function normalizeMemoryContent(text: string): string {
  const collapsed = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  // Trailing whitespace and punctuation carry no meaning for a short fact:
  // "Likes tea." and "likes tea" are one memory.
  return collapsed.replace(/[\s\p{P}]+$/u, "");
}
