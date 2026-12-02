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

/** Drop trailing spaces and tabs (not newlines) in O(trailing-run), no regex. */
function trimTrailingSpacesTabs(segment: string): string {
  let end = segment.length;
  while (end > 0) {
    const char = segment.charCodeAt(end - 1);
    if (char !== 0x20 && char !== 0x09) break; // space, tab
    end -= 1;
  }
  return end === segment.length ? segment : segment.slice(0, end);
}

/**
 * Remove every citation marker from text — the canonical `[citation:…]` form
 * and the bracket / zero-width-space variants a model emits — together with the
 * spaces or tabs immediately in front of each marker, and nothing else. All the
 * surrounding whitespace is left exactly as written, so code indentation, YAML,
 * list and table alignment survive. Linear in the text length (see
 * {@link CITATION_MARKER_PATTERN}; the trailing-space trim is a bounded scan per
 * segment), safe to run over unbounded stored message content. The result may
 * be empty (a message that was only a marker); the chat-history reader drops
 * such a message rather than returning it, so there is no fall-back.
 */
export function stripCitationMarkers(text: string): string {
  // Most messages carry no marker at all; this keeps the regex off their text.
  if (!text.includes("citation:")) return text;
  // Split on the marker (the pattern has no capture group, so only the text
  // between markers is returned). Trim the spaces/tabs a removed marker left
  // dangling at the end of each preceding segment; never touch the final one.
  const segments = text.split(CITATION_MARKER_PATTERN);
  if (segments.length === 1) return text; // "citation:" present but no marker
  const last = segments.length - 1;
  let result = "";
  for (let i = 0; i <= last; i += 1) {
    result += i < last ? trimTrailingSpacesTabs(segments[i]!) : segments[i]!;
  }
  return result;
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
