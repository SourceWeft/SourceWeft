export function shortSeoText(value: string, maxLength = 180) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  let prefix = normalized.slice(0, maxLength - 1);
  // A supplementary code point starting at the last retained unit crosses the cut.
  if ((normalized.codePointAt(prefix.length - 1) ?? 0) > 0xffff) {
    prefix = prefix.slice(0, -1);
  }
  return `${prefix.trimEnd()}…`;
}
