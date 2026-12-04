import { z } from "zod";
import { adminPageQueryShape, adminPageResponseSchema } from "./admin-paging";

/**
 * The admin's blog screen: a page of articles, each with all its language
 * versions and their status, one article on its own, one version's rendered
 * body for preview, importing Markdown files, and publishing or unpublishing.
 * All routes are under `/v1/blog/admin` and answer 403 to anyone who is not
 * an admin.
 */

export const blogAdminPostStatusSchema = z.enum([
  "draft",
  "published",
  "archived",
]);
export type BlogAdminPostStatus = z.infer<typeof blogAdminPostStatusSchema>;

export const blogAdminPostSchema = z.object({
  id: z.string(),
  articleId: z.string(),
  locale: z.string(),
  slug: z.string(),
  status: blogAdminPostStatusSchema,
  // False hides a post regardless of status (a Notion row with Sync off).
  syncEnabled: z.boolean(),
  title: z.string(),
  excerpt: z.string(),
  category: z.string().nullable(),
  tags: z.array(z.string()),
  readingTimeMinutes: z.number(),
  publishedAt: z.string().nullable(),
  // When the row was last written by an import or a sync.
  syncedAt: z.string(),
  source: z.enum(["markdown", "notion"]),
});
export type BlogAdminPost = z.infer<typeof blogAdminPostSchema>;

// What a version is to readers: `hidden` is a published post with sync off.
export const blogAdminVisibilitySchema = z.enum([
  "published",
  "draft",
  "archived",
  "hidden",
]);
export type BlogAdminVisibility = z.infer<typeof blogAdminVisibilitySchema>;

export const listBlogAdminPostsQuerySchema = z.object({
  // Part of the article id, or of any version's title or slug.
  q: z.string().trim().max(200).optional(),
  // Articles with some version in this state.
  status: blogAdminVisibilitySchema.optional(),
  ...adminPageQueryShape,
});
export type ListBlogAdminPostsInput = z.output<
  typeof listBlogAdminPostsQuerySchema
>;

// One article and every language version it has.
export const blogAdminArticleSchema = z.object({
  articleId: z.string(),
  versions: z.array(blogAdminPostSchema).min(1),
});
export type BlogAdminArticle = z.infer<typeof blogAdminArticleSchema>;

// GET /v1/blog/admin/posts: a page of articles, most recently written first.
// GET /v1/blog/admin/articles/:articleId answers one `BlogAdminArticle`.
export const listBlogAdminPostsResponseSchema = adminPageResponseSchema(
  blogAdminArticleSchema,
);
export type ListBlogAdminPostsResponse = z.infer<
  typeof listBlogAdminPostsResponseSchema
>;

// GET /v1/blog/admin/posts/:id
export const blogAdminPostDetailSchema = blogAdminPostSchema.extend({
  contentHtml: z.string(),
});
export type BlogAdminPostDetail = z.infer<typeof blogAdminPostDetailSchema>;

// POST /v1/blog/admin/posts/:id/status
export const setBlogAdminPostStatusRequestSchema = z.object({
  status: blogAdminPostStatusSchema,
});
export type SetBlogAdminPostStatusRequest = z.infer<
  typeof setBlogAdminPostStatusRequestSchema
>;

/** The largest image file an import may carry, before base64. */
export const BLOG_IMPORT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** The most image files one import may carry. */
export const BLOG_IMPORT_MAX_IMAGES = 30;

// POST /v1/blog/admin/import
export const importBlogMarkdownRequestSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(300),
        content: z.string().min(1).max(400_000),
      }),
    )
    .min(1)
    .max(100),
  // The image files the articles show. An article names one by its path
  // relative to the article's own: `![alt](shot.png)` beside `en.md`.
  images: z
    .array(
      z.object({
        path: z.string().min(1).max(300),
        contentBase64: z
          .string()
          .min(1)
          .max(Math.ceil(BLOG_IMPORT_IMAGE_MAX_BYTES / 3) * 4),
      }),
    )
    .max(BLOG_IMPORT_MAX_IMAGES)
    .optional(),
  // Validate and render only; nothing is written.
  dryRun: z.boolean().optional(),
});
export type ImportBlogMarkdownRequest = z.infer<
  typeof importBlogMarkdownRequestSchema
>;

export const importBlogMarkdownResponseSchema = z.object({
  dryRun: z.boolean(),
  // One entry per file, in upload order.
  posts: z.array(
    z.object({
      path: z.string(),
      articleId: z.string(),
      locale: z.string(),
      slug: z.string(),
      title: z.string(),
      // False when the import updated a post that already existed, whose
      // status and publish date were kept.
      created: z.boolean(),
    }),
  ),
});
export type ImportBlogMarkdownResponse = z.infer<
  typeof importBlogMarkdownResponseSchema
>;

// The `details` of the 400 an invalid import answers with.
export const importBlogMarkdownProblemsSchema = z.object({
  problems: z.array(z.object({ path: z.string(), message: z.string() })),
});
export type ImportBlogMarkdownProblems = z.infer<
  typeof importBlogMarkdownProblemsSchema
>;
