import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { BLOG_IMPORT_IMAGE_MAX_BYTES } from "@sourceweft/contracts";
import { join, posix, relative, sep } from "node:path";
import { buildBlogAssetStorageKey } from "./asset-key";
import {
  renderMarkdownContent,
  UnsupportedMarkdownError,
} from "./markdown-renderer";
import {
  parseMarkdownPost,
  validateMarkdownPosts,
  type ParsedMarkdownPost,
} from "./markdown-source";
import type { RenderedBlogContent } from "./notion-renderer";

/** One Markdown article as text, with the name it is reported under. */
export type MarkdownFile = { path: string; content: string };

/**
 * One image file that came with the articles. An article names it by its path
 * relative to the article's own file: `![alt](shot.png)` beside `en.md`.
 */
export type MarkdownImageFile = { path: string; bytes: Uint8Array };

/** An image an article uses, checked and addressed but not yet stored. */
export type PreparedMarkdownImage = {
  path: string;
  bytes: Uint8Array;
  contentType: string;
  sha256: string;
  storageKey: string;
  publicUrl: string;
};

export type PreparedMarkdownPost = {
  post: ParsedMarkdownPost;
  rendered: RenderedBlogContent;
  images: PreparedMarkdownImage[];
};

export type PrepareMarkdownOptions = {
  images?: MarkdownImageFile[];
  /**
   * The public address of a storage key. Absent on a deployment without the
   * public bucket, where an article with images is refused.
   */
  publicUrl?: (storageKey: string) => string;
};

/** The largest image file an article may carry. */
export const MARKDOWN_IMAGE_MAX_BYTES = BLOG_IMPORT_IMAGE_MAX_BYTES;

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

/** Every problem found in a batch of Markdown articles, per file. */
export class MarkdownImportError extends Error {
  constructor(readonly problems: Array<{ path: string; message: string }>) {
    super(
      problems
        .map((problem) =>
          problem.path
            ? `${problem.path}: ${problem.message}`
            : problem.message,
        )
        .join("\n"),
    );
    this.name = "MarkdownImportError";
  }
}

export type ImportMarkdownBlogOptions = {
  dir: string;
  dryRun?: boolean;
  validateOnly?: boolean;
};

export type ImportMarkdownBlogResult = {
  scanned: number;
  validated: number;
  upserted: number;
  published: number;
  dryRun: boolean;
  validateOnly: boolean;
};

export type WriteMarkdownPostsOptions = {
  /**
   * Keep an existing post's status and publish date and only update its
   * content and fields. An edited article uploaded again then stays as public
   * (or as hidden) as it was; a new post takes the status in its file.
   */
  preserveExistingStatus?: boolean;
};

/**
 * Parse, render and cross-check a batch of Markdown articles without touching
 * the database. Throws one `MarkdownImportError` listing every problem, so a
 * bad file fails the batch before anything is written.
 */
export function prepareMarkdownPosts(
  files: MarkdownFile[],
  options: PrepareMarkdownOptions = {},
): PreparedMarkdownPost[] {
  if (files.length === 0) {
    throw new MarkdownImportError([
      { path: "", message: "No Markdown files to import" },
    ]);
  }

  const problems: Array<{ path: string; message: string }> = [];
  const prepared: PreparedMarkdownPost[] = [];
  const imageFiles = new Map(
    (options.images ?? []).map((image) => [posix.normalize(image.path), image]),
  );
  const usedImages = new Set<string>();
  for (const file of files) {
    try {
      const post = parseMarkdownPost(file.content, file.path);
      const images = new Map<string, PreparedMarkdownImage>();
      const rendered = renderMarkdownContent(post.body, (source) => {
        const path = resolveImagePath(file.path, source);
        const image = imageFiles.get(path);
        if (!image) {
          throw new UnsupportedMarkdownError(
            `Image file is not in this import: ${path}`,
          );
        }
        usedImages.add(path);
        const prepared =
          images.get(path) ??
          prepareImage(image, path, post, options.publicUrl);
        images.set(path, prepared);
        return prepared.publicUrl;
      });
      prepared.push({ post, rendered, images: [...images.values()] });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The parser prefixes its own message with the path; say it once.
      problems.push({
        path: file.path,
        message: message.startsWith(`${file.path}:`)
          ? message.slice(file.path.length + 1).trim()
          : message,
      });
    }
  }
  // An image no article shows is most often a mistyped name.
  // Reported only for a batch that is otherwise sound: a refused article
  // leaves its own images unused.
  if (problems.length === 0) {
    for (const path of imageFiles.keys()) {
      if (!usedImages.has(path)) {
        problems.push({
          path,
          message: "No article in this import uses this image",
        });
      }
    }
  }
  if (problems.length > 0) {
    throw new MarkdownImportError(problems);
  }

  try {
    validateMarkdownPosts(prepared.map((entry) => entry.post));
  } catch (error) {
    throw new MarkdownImportError(
      (error instanceof Error ? error.message : String(error))
        .split("\n")
        .map((message) => ({ path: "", message })),
    );
  }

  return prepared;
}

/** `source` as written in the article at `articlePath`, as an import path. */
function resolveImagePath(articlePath: string, source: string) {
  let decoded = source;
  try {
    decoded = decodeURIComponent(source);
  } catch {
    // Not percent-encoded; the name is taken as written.
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("/")) {
    throw new UnsupportedMarkdownError(
      `An image must be a file imported with the article, named by its path beside the article: ${source}`,
    );
  }
  const path = posix.normalize(posix.join(posix.dirname(articlePath), decoded));
  if (path.startsWith("..")) {
    throw new UnsupportedMarkdownError(
      `Image path leaves the imported folder: ${source}`,
    );
  }
  return path;
}

function prepareImage(
  image: MarkdownImageFile,
  path: string,
  post: ParsedMarkdownPost,
  publicUrl: PrepareMarkdownOptions["publicUrl"],
): PreparedMarkdownImage {
  const contentType = sniffImageType(image.bytes);
  if (!contentType) {
    throw new UnsupportedMarkdownError(
      `Image must be a PNG, JPEG, WebP or GIF file: ${path}`,
    );
  }
  if (image.bytes.byteLength > MARKDOWN_IMAGE_MAX_BYTES) {
    throw new UnsupportedMarkdownError(
      `Image is larger than ${MARKDOWN_IMAGE_MAX_BYTES / 1024 / 1024} MB: ${path}`,
    );
  }
  if (!publicUrl) {
    throw new UnsupportedMarkdownError(
      "Images need the public asset bucket (PUBLIC_S3_*), which this deployment does not have",
    );
  }
  const sha256 = createHash("sha256").update(image.bytes).digest("hex");
  const storageKey = buildBlogAssetStorageKey({
    articleId: post.articleId,
    locale: post.locale,
    sha256,
    fileName: posix.basename(path),
  });
  return {
    path,
    bytes: image.bytes,
    contentType,
    sha256,
    storageKey,
    publicUrl: publicUrl(storageKey),
  };
}

/** The image type the bytes themselves say, whatever the file is called. */
function sniffImageType(bytes: Uint8Array) {
  const starts = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (starts([0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (starts([0x47, 0x49, 0x46, 0x38])) {
    return "image/gif";
  }
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/**
 * Write prepared articles to `blog_posts`, marked as Markdown-sourced. An
 * article's images are stored before its row, so a public article never
 * points at a picture that is not there yet.
 */
export async function writeMarkdownPosts(
  prepared: PreparedMarkdownPost[],
  options: WriteMarkdownPostsOptions = {},
) {
  // Loaded only when rows are written, so validating or dry-running a batch
  // needs no database connection.
  const {
    BLOG_SOURCE_MARKDOWN,
    buildBlogAssetId,
    buildBlogPostId,
    getBlogPostStates,
    pruneBlogAssets,
    upsertBlogAsset,
    upsertBlogPost,
  } = await import("./repository");

  const stored = new Map<string, { bucket: string }>();
  if (prepared.some((entry) => entry.images.length > 0)) {
    const { putPublicObject } = await import("../../shared/public-storage");
    for (const image of prepared.flatMap((entry) => entry.images)) {
      if (stored.has(image.storageKey)) {
        continue;
      }
      const object = await putPublicObject({
        key: image.storageKey,
        body: Buffer.from(image.bytes),
        contentType: image.contentType,
        // The key carries the content hash, so the object never changes.
        cacheControl: "public, max-age=31536000, immutable",
      });
      stored.set(image.storageKey, { bucket: object.bucket });
    }
  }

  const ids = prepared.map(({ post }) =>
    buildBlogPostId(post.articleId, post.locale),
  );
  const existing = options.preserveExistingStatus
    ? await getBlogPostStates(ids)
    : new Map<string, never>();

  const written: Array<{ id: string; created: boolean }> = [];
  for (const [index, { post, rendered, images }] of prepared.entries()) {
    const id = ids[index]!;
    const current = existing.get(id);
    await upsertBlogPost({
      id,
      articleId: post.articleId,
      locale: post.locale,
      slug: post.slug,
      // The status alone decides visibility for a Markdown article.
      syncEnabled: true,
      status: current?.status ?? post.status,
      title: post.title,
      excerpt: post.excerpt,
      contentHtml: rendered.contentHtml,
      contentText: rendered.contentText,
      readingTimeMinutes: rendered.readingTimeMinutes,
      seoTitle: post.seoTitle,
      seoDescription: post.seoDescription,
      canonicalUrl: post.canonicalUrl,
      ogImageAssetId: null,
      coverAssetId: null,
      authorName: post.authorName,
      category: post.category,
      tags: post.tags,
      featured: post.featured,
      featuredStartsAt: null,
      publishedAt: current ? current.publishedAt : post.publishedAt,
      updatedAt: post.updatedAt,
      sourceLastEditedAt: null,
      contentHash: rendered.contentHash,
      metadataJson: {
        source: BLOG_SOURCE_MARKDOWN,
        source_path_hash: createHash("sha256")
          .update(post.sourcePath)
          .digest("hex"),
        tags: post.tags,
      },
    });
    const assetIds: string[] = [];
    for (const image of images) {
      const assetId = buildBlogAssetId({
        postId: id,
        kind: "content_image",
        sha256: image.sha256,
      });
      await upsertBlogAsset({
        id: assetId,
        postId: id,
        assetKind: "content_image",
        asset: {
          storageBucket: stored.get(image.storageKey)?.bucket ?? "",
          storageKey: image.storageKey,
          publicUrl: image.publicUrl,
          contentType: image.contentType,
          sizeBytes: image.bytes.byteLength,
          sha256: image.sha256,
          sourceUrlHash: createHash("sha256")
            .update(`markdown:${image.path}`)
            .digest("hex"),
        },
        altText: null,
      });
      assetIds.push(assetId);
    }
    // Images the article no longer shows stop being listed as its assets.
    await pruneBlogAssets({ postId: id, keepAssetIds: assetIds });
    written.push({ id, created: !current });
  }

  return written;
}

/**
 * Publish articles from a directory of Markdown files, the second way into
 * `blog_posts` beside the Notion sync. A post absent from the directory is
 * left as it is: unpublishing is done by setting `status` in its file.
 */
export async function importMarkdownBlog(
  options: ImportMarkdownBlogOptions,
): Promise<ImportMarkdownBlogResult> {
  const dryRun = Boolean(options.dryRun);
  const validateOnly = Boolean(options.validateOnly);
  const paths = await listMarkdownFiles(options.dir);
  if (paths.length === 0) {
    throw new Error(`No .md files found under ${options.dir}`);
  }

  const importPath = (path: string) =>
    relative(options.dir, path).split(sep).join("/");
  const imagePaths = await listFiles(options.dir, IMAGE_EXTENSIONS);
  const prepared = prepareMarkdownPosts(
    await Promise.all(
      paths.map(async (path) => ({
        path: importPath(path),
        content: await readFile(path, "utf8"),
      })),
    ),
    {
      images: await Promise.all(
        imagePaths.map(async (path) => ({
          path: importPath(path),
          bytes: await readFile(path),
        })),
      ),
      publicUrl:
        imagePaths.length > 0
          ? await publicUrlFor(validateOnly || dryRun)
          : undefined,
    },
  );

  const result: ImportMarkdownBlogResult = {
    scanned: paths.length,
    validated: prepared.length,
    upserted: 0,
    published: prepared.filter((entry) => entry.post.status === "published")
      .length,
    dryRun,
    validateOnly,
  };
  if (validateOnly) {
    return result;
  }
  if (dryRun) {
    result.upserted = prepared.length;
    return result;
  }

  result.upserted = (await writeMarkdownPosts(prepared)).length;
  return result;
}

/**
 * How image addresses are built. A run that writes nothing needs no bucket:
 * its addresses are stand-ins nobody is served.
 */
async function publicUrlFor(writesNothing: boolean) {
  if (writesNothing) {
    return (storageKey: string) => `https://assets.invalid/${storageKey}`;
  }
  const { isPublicStorageConfigured, publicObjectUrl } =
    await import("../../shared/public-storage");
  return isPublicStorageConfigured() ? publicObjectUrl : undefined;
}

function listMarkdownFiles(dir: string) {
  return listFiles(dir, [".md"]);
}

async function listFiles(dir: string, extensions: string[]): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(path, extensions)));
    } else if (
      entry.isFile() &&
      extensions.some((extension) =>
        entry.name.toLowerCase().endsWith(extension),
      )
    ) {
      files.push(path);
    }
  }
  return files.sort();
}
