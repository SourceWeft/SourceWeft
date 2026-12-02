import type { AgentCitation } from "../citation-registry";

const CITATION_LIKE_MARKER_PATTERN =
  /[[【]\u200B?citation:\s*([\w:-]+(?:\s*,\s*[\w:-]+)*)\s*\u200B?[\]】]/g;

/**
 * A whole citation marker (any variant above) with any space left in front of
 * it, for stripping markers out of text. Derived from the one marker pattern so
 * the two never drift and no zero-width-space literal is retyped.
 */
const CITATION_MARKER_STRIP_PATTERN = new RegExp(
  `[ \\t]*${CITATION_LIKE_MARKER_PATTERN.source}`,
  "g",
);

/**
 * Remove every citation marker from text — the canonical `[citation:…]` form
 * and the bracket / zero-width-space variants a model emits — plus the space
 * left in front of one. The single, variant-aware helper the chat-history read
 * path (and anything else surfacing stored assistant text) uses so a marker can
 * never be mistaken for the reader's own content. Falls back to the input if
 * stripping would empty the text.
 */
export function stripCitationMarkers(text: string): string {
  const stripped = text
    .replace(CITATION_MARKER_STRIP_PATTERN, "")
    .replace(/[ \t]+$/gm, "")
    .trim();
  return stripped || text;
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
    .replace(
      /\s*[[【]\u200B?citation:\s*([\w:-]+(?:\s*,\s*[\w:-]+)*)\s*\u200B?[\]】]/g,
      (match, keys: string) => {
        markerCount += 1;
        const trimmed = match.trim();
        const canonical = /^\[citation:[\w:-]+\]$/.test(trimmed);
        const key = keys.trim();
        const citation = canonical
          ? (allowed.get(key) ?? citationByChunkId.get(key))
          : null;
        if (!citation) {
          invalidKeys.add(key);
          return "";
        }

        validMarkerCount += 1;
        usedKeys.add(citation.citation);
        return match.replace(
          CITATION_LIKE_MARKER_PATTERN,
          `[citation:${citation.citation}]`,
        );
      },
    )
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
