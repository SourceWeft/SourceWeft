import type { BlogLocale } from "./locales";

/**
 * Where a blog asset lives in the public bucket. The key carries the content
 * hash, so the same bytes always land on the same object and a changed file
 * gets a new address.
 */
export function buildBlogAssetStorageKey(input: {
  articleId: string;
  locale: BlogLocale;
  sha256: string;
  fileName: string;
}) {
  return [
    "blog",
    sanitizeAssetFileName(input.articleId),
    input.locale,
    `${input.sha256}-${sanitizeAssetFileName(input.fileName)}`,
  ].join("/");
}

export function sanitizeAssetFileName(fileName: string) {
  const sanitized = fileName
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);

  return sanitized || "asset";
}
