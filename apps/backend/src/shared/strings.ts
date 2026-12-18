export function normalizeContentTitle(
  value: string | undefined,
  fallback: string,
) {
  const normalized = value?.trim();
  if (!normalized) {
    return fallback;
  }

  return normalized.slice(0, 200);
}

/**
 * A title or heading path as it goes into a system prompt: one line, and short
 * enough that a pasted paragraph cannot crowd out the rest. Not escaped.
 */
export function promptTitle(value: string): string {
  return (
    value
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160)
      // Half of a two-unit character is not valid text.
      .replace(/[\uD800-\uDBFF]$/, "")
  );
}

/**
 * A search term as a literal inside a LIKE/ILIKE pattern. Unescaped, a `%` or
 * `_` someone typed is a wildcard — "100%" matched every skill — and a lone
 * `\` swallows the wildcard the caller appends. PostgreSQL's default LIKE
 * escape character is the backslash, so no ESCAPE clause is needed.
 */
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * `<`/`>`/`&` escaped so a piece of untrusted text (a feed trigger, a stored
 * chat message surfaced to the model) can never close the tag it is rendered
 * inside or open a fake one of its own. Shared so the assistant router and the
 * chat-history tools escape identically from one place.
 */
export function escapeTagText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
