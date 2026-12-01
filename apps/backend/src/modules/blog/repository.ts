import { createHash } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type {
  BlogAdminVisibility,
  ListBlogAdminPostsInput,
} from "@sourceweft/contracts";
import { blogAssets, blogPosts, db } from "@sourceweft/db";
import { BLOG_LOCALES, type BlogLocale } from "./locales";
import type { UploadedBlogAsset } from "./public-storage";

export type BlogPostStatus = "draft" | "published" | "archived";
export type BlogAssetKind = "cover" | "og_image" | "content_image" | "file";

/**
 * `metadata_json.source` on a row written from a Markdown file. Rows without it
 * come from Notion.
 */
export const BLOG_SOURCE_MARKDOWN = "markdown";

export type BlogPostUpsertInput = {
  id: string;
  articleId: string;
  locale: BlogLocale;
  slug: string;
  syncEnabled: boolean;
  status: BlogPostStatus;
  title: string;
  excerpt: string;
  contentHtml: string;
  contentText: string;
  readingTimeMinutes: number;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl: string | null;
  ogImageAssetId: string | null;
  coverAssetId: string | null;
  authorName: string | null;
  category: string | null;
  tags: string[];
  featured: boolean;
  featuredStartsAt: Date | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  sourceLastEditedAt: Date | null;
  contentHash: string;
  metadataJson: Record<string, unknown>;
};

export function buildBlogPostId(articleId: string, locale: BlogLocale) {
  const digest = createHash("sha256")
    .update(`${articleId}:${locale}`)
    .digest("hex")
    .slice(0, 28);

  return `blog_post_${digest}`;
}

export function buildBlogAssetId(input: {
  postId: string;
  kind: BlogAssetKind;
  sha256: string;
}) {
  const digest = createHash("sha256")
    .update(`${input.postId}:${input.kind}:${input.sha256}`)
    .digest("hex")
    .slice(0, 28);

  return `blog_asset_${digest}`;
}

export async function upsertBlogPost(input: BlogPostUpsertInput) {
  const now = new Date();

  await db
    .insert(blogPosts)
    .values({
      id: input.id,
      articleId: input.articleId,
      locale: input.locale,
      slug: input.slug,
      syncEnabled: input.syncEnabled,
      status: input.status,
      title: input.title,
      excerpt: input.excerpt,
      contentHtml: input.contentHtml,
      contentText: input.contentText,
      readingTimeMinutes: input.readingTimeMinutes,
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
      canonicalUrl: input.canonicalUrl,
      ogImageAssetId: input.ogImageAssetId,
      coverAssetId: input.coverAssetId,
      authorName: input.authorName,
      category: input.category,
      tags: input.tags,
      featured: input.featured,
      featuredStartsAt: input.featuredStartsAt,
      publishedAt: input.publishedAt,
      updatedAt: input.updatedAt,
      sourceLastEditedAt: input.sourceLastEditedAt,
      contentHash: input.contentHash,
      metadataJson: input.metadataJson,
      syncedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [blogPosts.articleId, blogPosts.locale],
      set: {
        slug: input.slug,
        syncEnabled: input.syncEnabled,
        status: input.status,
        title: input.title,
        excerpt: input.excerpt,
        contentHtml: input.contentHtml,
        contentText: input.contentText,
        readingTimeMinutes: input.readingTimeMinutes,
        seoTitle: input.seoTitle,
        seoDescription: input.seoDescription,
        canonicalUrl: input.canonicalUrl,
        ogImageAssetId: input.ogImageAssetId,
        coverAssetId: input.coverAssetId,
        authorName: input.authorName,
        category: input.category,
        tags: input.tags,
        featured: input.featured,
        featuredStartsAt: input.featuredStartsAt,
        publishedAt: input.publishedAt,
        updatedAt: input.updatedAt,
        sourceLastEditedAt: input.sourceLastEditedAt,
        contentHash: input.contentHash,
        metadataJson: input.metadataJson,
        syncedAt: now,
      },
    });
}

export async function upsertBlogPostShell(input: {
  id: string;
  articleId: string;
  locale: BlogLocale;
  slug: string;
  syncEnabled: boolean;
  status: BlogPostStatus;
  title: string;
  excerpt: string;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl: string | null;
  authorName: string | null;
  category: string | null;
  tags: string[];
  featured: boolean;
  featuredStartsAt: Date | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  sourceLastEditedAt: Date | null;
  metadataJson: Record<string, unknown>;
}) {
  const now = new Date();

  await db
    .insert(blogPosts)
    .values({
      id: input.id,
      articleId: input.articleId,
      locale: input.locale,
      slug: input.slug,
      syncEnabled: input.syncEnabled,
      status: input.status,
      title: input.title,
      excerpt: input.excerpt,
      seoTitle: input.seoTitle,
      seoDescription: input.seoDescription,
      canonicalUrl: input.canonicalUrl,
      authorName: input.authorName,
      category: input.category,
      tags: input.tags,
      featured: input.featured,
      featuredStartsAt: input.featuredStartsAt,
      publishedAt: input.publishedAt,
      updatedAt: input.updatedAt,
      sourceLastEditedAt: input.sourceLastEditedAt,
      metadataJson: input.metadataJson,
      syncedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [blogPosts.articleId, blogPosts.locale],
      set: {
        slug: input.slug,
        syncEnabled: input.syncEnabled,
        status: input.status,
        title: input.title,
        excerpt: input.excerpt,
        seoTitle: input.seoTitle,
        seoDescription: input.seoDescription,
        canonicalUrl: input.canonicalUrl,
        authorName: input.authorName,
        category: input.category,
        tags: input.tags,
        featured: input.featured,
        featuredStartsAt: input.featuredStartsAt,
        publishedAt: input.publishedAt,
        updatedAt: input.updatedAt,
        sourceLastEditedAt: input.sourceLastEditedAt,
        metadataJson: input.metadataJson,
        syncedAt: now,
      },
    });
}

export async function upsertBlogAsset(input: {
  id: string;
  postId: string;
  assetKind: BlogAssetKind;
  asset: UploadedBlogAsset;
  altText: string | null;
}) {
  await db
    .insert(blogAssets)
    .values({
      id: input.id,
      postId: input.postId,
      assetKind: input.assetKind,
      storageBucket: input.asset.storageBucket,
      storageKey: input.asset.storageKey,
      publicUrl: input.asset.publicUrl,
      contentType: input.asset.contentType,
      sizeBytes: input.asset.sizeBytes,
      sha256: input.asset.sha256,
      sourceUrlHash: input.asset.sourceUrlHash,
      altText: input.altText,
    })
    .onConflictDoUpdate({
      target: [blogAssets.postId, blogAssets.assetKind, blogAssets.sha256],
      set: {
        storageBucket: input.asset.storageBucket,
        storageKey: input.asset.storageKey,
        publicUrl: input.asset.publicUrl,
        contentType: input.asset.contentType,
        sizeBytes: input.asset.sizeBytes,
        sourceUrlHash: input.asset.sourceUrlHash,
        altText: input.altText,
      },
    });
}

export async function markBlogPostHidden(input: {
  id: string;
}) {
  await db
    .update(blogPosts)
    .set({
      status: "archived",
      syncEnabled: false,
      syncedAt: new Date(),
    })
    .where(eq(blogPosts.id, input.id));
}

export async function listBlogPostIdentities(input: {
  articleId?: string | null;
  locale?: BlogLocale | null;
}) {
  const conditions = [
    input.articleId ? eq(blogPosts.articleId, input.articleId) : null,
    input.locale ? eq(blogPosts.locale, input.locale) : null,
  ].filter((condition) => condition !== null);

  const query = db
    .select({
      id: blogPosts.id,
      articleId: blogPosts.articleId,
      locale: blogPosts.locale,
      metadataJson: blogPosts.metadataJson,
    })
    .from(blogPosts);

  const rows =
    conditions.length > 0 ? await query.where(and(...conditions)) : await query;

  return rows.map((row) => ({
    id: row.id,
    articleId: row.articleId,
    locale: row.locale,
    source: sourceOf(row.metadataJson),
  }));
}

export async function pruneBlogAssets(input: {
  postId: string;
  keepAssetIds: string[];
}) {
  if (input.keepAssetIds.length === 0) {
    await db.delete(blogAssets).where(eq(blogAssets.postId, input.postId));
    return;
  }

  await db
    .delete(blogAssets)
    .where(
      and(
        eq(blogAssets.postId, input.postId),
        notInArray(blogAssets.id, input.keepAssetIds),
      ),
    );
}


function sourceOf(metadataJson: Record<string, unknown> | null | undefined) {
  return metadataJson?.source === BLOG_SOURCE_MARKDOWN
    ? ("markdown" as const)
    : ("notion" as const);
}

const adminSummaryColumns = {
  id: blogPosts.id,
  articleId: blogPosts.articleId,
  locale: blogPosts.locale,
  slug: blogPosts.slug,
  status: blogPosts.status,
  syncEnabled: blogPosts.syncEnabled,
  title: blogPosts.title,
  excerpt: blogPosts.excerpt,
  category: blogPosts.category,
  tags: blogPosts.tags,
  readingTimeMinutes: blogPosts.readingTimeMinutes,
  publishedAt: blogPosts.publishedAt,
  syncedAt: blogPosts.syncedAt,
  metadataJson: blogPosts.metadataJson,
};

function toAdminSummary<
  Row extends { metadataJson: Record<string, unknown> },
>(row: Row) {
  const { metadataJson, ...rest } = row;
  return { ...rest, source: sourceOf(metadataJson) };
}

function visibilityFilter(visibility: BlogAdminVisibility): SQL {
  switch (visibility) {
    case "published":
      return and(
        eq(blogPosts.status, "published"),
        eq(blogPosts.syncEnabled, true),
      )!;
    case "hidden":
      return and(
        eq(blogPosts.status, "published"),
        eq(blogPosts.syncEnabled, false),
      )!;
    case "draft":
    case "archived":
      return eq(blogPosts.status, visibility);
  }
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Every version of these articles, each article's in `BLOG_LOCALES` order. */
async function adminVersionsOf(articleIds: string[]) {
  const rows = await db
    .select(adminSummaryColumns)
    .from(blogPosts)
    .where(inArray(blogPosts.articleId, articleIds));
  const order = (locale: string) =>
    (BLOG_LOCALES as readonly string[]).indexOf(locale);
  rows.sort((a, b) => order(a.locale) - order(b.locale));

  return articleIds.map((articleId) => ({
    articleId,
    versions: rows
      .filter((row) => row.articleId === articleId)
      .map(toAdminSummary),
  }));
}

/**
 * A page of articles, whatever their status, for the admin's list: the most
 * recently written first, each with all its versions. The search and the
 * status may be satisfied by different versions of one article.
 */
export async function listBlogArticlesForAdmin(input: ListBlogAdminPostsInput) {
  const { page, pageSize } = input;
  const q = input.q?.trim();
  const pattern = q ? `%${escapeLike(q)}%` : null;
  const having = and(
    pattern
      ? sql`bool_or(${or(
          ilike(blogPosts.articleId, pattern),
          ilike(blogPosts.title, pattern),
          ilike(blogPosts.slug, pattern),
        )})`
      : undefined,
    input.status
      ? sql`bool_or(${visibilityFilter(input.status)})`
      : undefined,
  );

  const matched = db
    .select({ articleId: blogPosts.articleId })
    .from(blogPosts)
    .groupBy(blogPosts.articleId)
    .having(having)
    .as("matched");
  const [counted, rows] = await Promise.all([
    db.select({ total: count() }).from(matched),
    db
      .select({ articleId: blogPosts.articleId })
      .from(blogPosts)
      .groupBy(blogPosts.articleId)
      .having(having)
      // `article_id` is unique per group, so an article is on one page only.
      .orderBy(
        desc(sql`max(${blogPosts.syncedAt})`),
        asc(blogPosts.articleId),
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);

  return {
    items:
      rows.length > 0
        ? await adminVersionsOf(rows.map((row) => row.articleId))
        : [],
    total: counted[0]?.total ?? 0,
  };
}

/** One article with all its versions, or null when it has no post. */
export async function getBlogArticleForAdmin(articleId: string) {
  const [article] = await adminVersionsOf([articleId]);
  return article && article.versions.length > 0 ? article : null;
}

/** How many language versions are drafts and how many readers can see. */
export async function countBlogPostsForAdmin() {
  const rows = await db
    .select({
      status: blogPosts.status,
      syncEnabled: blogPosts.syncEnabled,
      total: sql<number>`count(*)::int`,
    })
    .from(blogPosts)
    .groupBy(blogPosts.status, blogPosts.syncEnabled);
  let drafts = 0;
  let published = 0;
  for (const row of rows) {
    if (row.status === "draft") drafts += row.total;
    // A published row with sync turned off is hidden from readers.
    if (row.status === "published" && row.syncEnabled) published += row.total;
  }
  return { drafts, published };
}

/** One post with its rendered body, for the admin's preview. */
export async function getBlogPostForAdmin(id: string) {
  const [row] = await db
    .select({ ...adminSummaryColumns, contentHtml: blogPosts.contentHtml })
    .from(blogPosts)
    .where(eq(blogPosts.id, id))
    .limit(1);
  if (!row) {
    return null;
  }
  const { contentHtml, ...summary } = row;
  return { ...toAdminSummary(summary), contentHtml };
}

/** The status and publish date of the posts that exist among `ids`. */
export async function getBlogPostStates(ids: string[]) {
  const states = new Map<
    string,
    { status: BlogPostStatus; publishedAt: Date | null }
  >();
  if (ids.length === 0) {
    return states;
  }
  const rows = await db
    .select({
      id: blogPosts.id,
      status: blogPosts.status,
      publishedAt: blogPosts.publishedAt,
    })
    .from(blogPosts)
    .where(inArray(blogPosts.id, ids));
  for (const row of rows) {
    states.set(row.id, { status: row.status, publishedAt: row.publishedAt });
  }
  return states;
}

/**
 * Publish, unpublish or archive a post. Publishing makes it visible whatever
 * source it came from and dates it now when it has no publish date yet.
 */
export async function setBlogPostStatus(input: {
  id: string;
  status: BlogPostStatus;
}) {
  const [current] = await db
    .select({ publishedAt: blogPosts.publishedAt })
    .from(blogPosts)
    .where(eq(blogPosts.id, input.id))
    .limit(1);
  if (!current) {
    return null;
  }

  await db
    .update(blogPosts)
    .set(
      input.status === "published"
        ? {
            status: "published",
            syncEnabled: true,
            publishedAt: current.publishedAt ?? new Date(),
          }
        : { status: input.status },
    )
    .where(eq(blogPosts.id, input.id));

  return getBlogPostForAdmin(input.id);
}
