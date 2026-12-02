import type { AgentCitation } from "../citation-registry";

const CITATION_LIKE_MARKER_PATTERN =
  /[[【]\u200B?citation:\s*([\w:-]+(?:\s*,\s*[\w:-]+)*)\s*\u200B?[\]】]/g;

/**
 * A single citation marker, no leading whitespace and with its interior length
 * bounded. Built with `new RegExp` from a string so the zero-width-space escape
 * survives the source, and deliberately NOT derived from
 * {@link CITATION_LIKE_MARKER_PATTERN}: that pattern's leading `[ \t]*` and
 * unbounded `\s*` both backtrack O(n^2) over long whitespace runs in unbounded
 * user text, which {@link stripCitationMarkers} must never do. A bare char class
 * with a bounded `{0,256}` cannot backtrack, and the leading bracket lets the
 * engine skip non-marker positions in O(1).
 */
const CITATION_MARKER_PATTERN = new RegExp(
  "[\\[【]\\u200B?citation:[\\w:,\\s\\u200B-]{0,256}[\\]】]",
  "g",
);

/**
 * Remove every citation marker from text — the canonical `[citation:…]` form
 * and the bracket / zero-width-space variants a model emits. Linear in the
 * length of the text (see {@link CITATION_MARKER_PATTERN}), so it is safe to run
 * over unbounded stored message content. The result may be empty (a message
 * that was only a marker); the chat-history reader drops such a message rather
 * than returning it, so there is no fall-back to the un-stripped original.
 */
export function stripCitationMarkers(text: string): string {
  // Most messages carry no marker at all; this keeps the regex off their text.
  if (!text.includes("citation:")) return text;
  const withoutMarkers = text.replace(CITATION_MARKER_PATTERN, "");
  if (withoutMarkers === text) return text;
  // Removing a marker between two words leaves a doubled space; collapse runs of
  // spaces/tabs and tidy each line's end. Every pass is single-scan (no failing
  // follow to backtrack into), so this stays linear on very long messages.
  return withoutMarkers
    .replace(/[ \t]{2,}/g, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

export function normalizeAssistantCitations(input: {
  assistantText: string;
  citations: AgentCitation[];
}) {
  const allowed = new Map(
    input.citations.map((citation) => [citation.citation, citation]),
  );
  const citationByChunkId = new Map(
    input.citations.map((citation) => [citation.chunkId, citation]),
  );
  const usedKeys = new Set<string>();
  const invalidKeys = new Set<string>();
  let markerCount = 0;
  let validMarkerCount = 0;

  const text = input.assistantText
    .replace(/\s*[[【]\u200B?citation:\s*([\w:-]+(?:\s*,\s*[\w:-]+)*)\s*\u200B?[\]】]/g, (match, keys: string) => {
      markerCount += 1;
      const trimmed = match.trim();
      const canonical = /^\[citation:[\w:-]+\]$/.test(trimmed);
      const key = keys.trim();
      const citation = canonical ? allowed.get(key) ?? citationByChunkId.get(key) : null;
      if (!citation) {
        invalidKeys.add(key);
        return "";
      }

      validMarkerCount += 1;
      usedKeys.add(citation.citation);
      return match.replace(CITATION_LIKE_MARKER_PATTERN, `[citation:${citation.citation}]`);
    })
    .replace(/[ \t]+([,.;:!?])/g, "$1")
    .replace(/[ \t]+([，。；：！？])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  const citations = [...usedKeys]
    .map((key) => allowed.get(key))
    .filter((citation): citation is AgentCitation => Boolean(citation));

  return {
    text,
    citations,
    invalidKeys: [...invalidKeys],
    removedInvalidCitations: invalidKeys.size > 0,
    markerCount,
    validMarkerCount,
  };
}
