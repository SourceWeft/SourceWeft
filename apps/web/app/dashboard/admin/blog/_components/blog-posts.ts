import type { BlogAdminPost } from "@sourceweft/contracts";

/** What a reader can see: `hidden` is a published row with sync turned off. */
export type BlogPostVisibility = "published" | "draft" | "archived" | "hidden";

export const BLOG_ADMIN_HREF = "/dashboard/admin/blog";

export const VISIBILITY_VARIANT: Record<
  BlogPostVisibility,
  "default" | "secondary" | "outline" | "destructive"
> = {
  published: "default",
  draft: "secondary",
  archived: "outline",
  hidden: "destructive",
};

export function visibilityOf(
  post: Pick<BlogAdminPost, "status" | "syncEnabled">,
): BlogPostVisibility {
  if (post.status === "published") return post.syncEnabled ? "published" : "hidden";
  return post.status;
}

/** The public address of a post, in its own language. */
export function blogPostPublicPath(post: Pick<BlogAdminPost, "locale" | "slug">) {
  return `${post.locale === "en" ? "" : `/${post.locale}`}/blog/${post.slug}`;
}

/** The admin page of an article, optionally opened on one language version. */
export function blogArticleAdminHref(articleId: string, locale?: string) {
  const path = `${BLOG_ADMIN_HREF}/${encodeURIComponent(articleId)}`;
  return locale ? `${path}?locale=${encodeURIComponent(locale)}` : path;
}
