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
 * A search term as a literal inside a LIKE/ILIKE pattern. Unescaped, a `%` or
 * `_` someone typed is a wildcard — "100%" matched every skill — and a lone
 * `\` swallows the wildcard the caller appends. PostgreSQL's default LIKE
 * escape character is the backslash, so no ESCAPE clause is needed.
 */
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}
