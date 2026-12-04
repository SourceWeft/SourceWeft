"use client";

import * as React from "react";
import Link from "next/link";
import { Loader2, RefreshCw, Upload, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  BLOG_IMPORT_IMAGE_MAX_BYTES,
  blogAdminVisibilitySchema,
  type BlogAdminArticle,
  type ImportBlogMarkdownResponse,
} from "@sourceweft/contracts";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import {
  blogViewSearch,
  changeBlogView,
  parseBlogView,
} from "../../../../../lib/admin-blog-query";
import {
  importBlogMarkdown,
  importProblems,
  listBlogAdminPosts,
} from "../../../../../lib/blog-admin";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import {
  AdminDataTable,
  type AdminColumn,
} from "../../_components/admin-data-table";
import { AdminFilterSelect } from "../../_components/admin-filter-select";
import { AdminSearchInput } from "../../_components/admin-search-input";
import { AdminError } from "../../_components/admin-ui";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { useAdminPage } from "../../_components/use-admin-page";
import {
  VISIBILITY_VARIANT,
  blogArticleAdminHref,
  visibilityOf,
} from "./blog-posts";

const blogViewCodec = {
  parse: parseBlogView,
  toSearch: blogViewSearch,
  change: changeBlogView,
};

type ImportState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done"; result: ImportBlogMarkdownResponse }
  | {
      kind: "failed";
      message: string;
      problems: Array<{ path: string; message: string }>;
    };

/**
 * Every article as one table row, a page at a time; a row opens the article's
 * own page. What the list shows (page, search, status) lives in the address.
 */
const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

/** An article's picture, as opposed to the article's Markdown file. */
function isImageFile(file: File) {
  return file.type.startsWith("image/") || IMAGE_FILE.test(file.name);
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function BlogAdmin() {
  const t = useTranslations("dashboardBlogAdmin");
  const locale = useLocale();
  // `view` is what the address shows and what is loaded; `requested` is what the
  // controls show and change.
  const { view, requested, revision, pending, go, apply } =
    useAdminListView(blogViewCodec);

  const fetch = React.useCallback(() => listBlogAdminPosts(view), [view]);
  const { data, busy, error, reload } = useAdminPage({
    page: view.page,
    fetch,
    // A change already on its way wins; its own load follows.
    onPastEnd: (lastPage) => {
      if (!pending.current) go({ ...view, page: lastPage });
    },
  });

  const [importState, setImportState] = React.useState<ImportState>({
    kind: "idle",
  });
  const fileInput = React.useRef<HTMLInputElement>(null);
  // A reset also drops a search still being typed, which `view` does not show.
  const [resets, setResets] = React.useState(0);
  const search = React.useCallback(
    (query: string) => apply({ query }),
    [apply],
  );
  const reset = () => {
    setResets((count) => count + 1);
    apply({ query: "", status: undefined });
  };

  // New articles sort first, so an import shows page 1. An import is slow: this
  // is called through a ref, to act on the view asked for when it finishes.
  const showNewest = () => {
    apply({ page: 1 });
    // A new address loads by itself; the one already shown does not.
    if (blogViewSearch({ ...requested, page: 1 }) === blogViewSearch(view)) {
      void reload();
    }
  };
  const afterImport = React.useRef(showNewest);
  React.useEffect(() => {
    afterImport.current = showNewest;
    // After leaving, a finished import must not bring the list back.
    return () => {
      afterImport.current = () => {};
    };
  });

  const columns = React.useMemo<AdminColumn<BlogAdminArticle>[]>(() => {
    const dateTime = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return [
      {
        id: "article",
        header: t("columns.article"),
        // Takes the room that is left, but never less than 12rem plus padding.
        className: "w-1/2 max-w-0 min-w-56 px-4",
        cell: (article) => (
          <>
            <Link
              className="block truncate font-medium hover:underline"
              href={blogArticleAdminHref(article.articleId)}
            >
              {article.versions[0]!.title}
            </Link>
            <span className="block truncate font-mono text-xs text-muted-foreground">
              {article.articleId}
            </span>
          </>
        ),
      },
      {
        id: "category",
        header: t("columns.category"),
        className: "text-muted-foreground",
        cell: (article) => article.versions[0]!.category ?? "—",
      },
      {
        id: "languages",
        header: t("columns.languages"),
        cell: (article) => (
          <span className="flex flex-wrap gap-1">
            {article.versions.map((post) => (
              <Badge
                asChild
                key={post.id}
                variant={VISIBILITY_VARIANT[visibilityOf(post)]}
              >
                <Link
                  href={blogArticleAdminHref(article.articleId, post.locale)}
                >
                  {post.locale} · {t(`visibility.${visibilityOf(post)}`)}
                </Link>
              </Badge>
            ))}
          </span>
        ),
      },
      {
        id: "imported",
        header: t("columns.imported"),
        className: "px-4 text-right",
        cell: (article) => (
          <span className="text-xs text-muted-foreground">
            {dateTime.format(
              new Date(
                article.versions
                  .map((post) => post.syncedAt)
                  .sort()
                  .at(-1)!,
              ),
            )}
          </span>
        ),
      },
    ];
  }, [locale, t]);

  async function importFiles(list: FileList | null) {
    const files = [...(list ?? [])];
    if (files.length === 0) return;
    setImportState({ kind: "running" });
    try {
      // A folder upload carries the relative path; a plain pick only the name.
      const pathOf = (file: File) => file.webkitRelativePath || file.name;
      const articles = files.filter((file) => !isImageFile(file));
      const pictures = files.filter(isImageFile);
      const tooLarge = pictures.filter(
        (file) => file.size > BLOG_IMPORT_IMAGE_MAX_BYTES,
      );
      if (tooLarge.length > 0) {
        setImportState({
          kind: "failed",
          message: t("import.failed"),
          problems: tooLarge.map((file) => ({
            path: pathOf(file),
            message: t("import.imageTooLarge", {
              megabytes: BLOG_IMPORT_IMAGE_MAX_BYTES / 1024 / 1024,
            }),
          })),
        });
        return;
      }
      const result = await importBlogMarkdown(
        await Promise.all(
          articles.map(async (file) => ({
            path: pathOf(file),
            content: await file.text(),
          })),
        ),
        await Promise.all(
          pictures.map(async (file) => ({
            path: pathOf(file),
            contentBase64: toBase64(new Uint8Array(await file.arrayBuffer())),
          })),
        ),
      );
      setImportState({ kind: "done", result });
      afterImport.current();
    } catch (caught) {
      setImportState({
        kind: "failed",
        message: errorMessage(caught, t("import.failed")),
        problems: importProblems(caught) ?? [],
      });
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("heading")}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t("description")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            aria-label={t("refresh")}
            onClick={() => void reload()}
            size="icon"
            variant="outline"
          >
            <RefreshCw className="size-4" />
          </Button>
          <input
            accept=".md,text/markdown,.png,.jpg,.jpeg,.webp,.gif"
            className="sr-only"
            data-testid="blog-import-input"
            multiple
            onChange={(event) => void importFiles(event.target.files)}
            ref={fileInput}
            type="file"
          />
          <Button
            disabled={importState.kind === "running"}
            onClick={() => fileInput.current?.click()}
          >
            {importState.kind === "running" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Upload className="size-4" />
            )}
            {t("import.button")}
          </Button>
        </div>
      </div>

      {importState.kind === "done" ? (
        <div
          className="mt-4 rounded-md border border-border bg-muted/40 px-4 py-3 text-sm"
          role="status"
        >
          <p className="font-medium">
            {t("import.done", {
              count: importState.result.posts.length,
              created: importState.result.posts.filter((post) => post.created)
                .length,
              updated: importState.result.posts.filter((post) => !post.created)
                .length,
            })}
          </p>
          <p className="mt-1 text-muted-foreground">{t("import.doneHint")}</p>
        </div>
      ) : null}
      {importState.kind === "failed" ? (
        <div
          className="mt-4 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm"
          role="alert"
        >
          <p className="font-medium text-destructive">
            {importState.problems.length > 0
              ? t("import.refused")
              : importState.message}
          </p>
          {importState.problems.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {importState.problems.map((problem, index) => (
                <li key={`${problem.path}-${index}`}>
                  {problem.path ? (
                    <span className="font-mono text-xs">{problem.path}</span>
                  ) : null}
                  <pre className="whitespace-pre-wrap font-sans text-xs text-muted-foreground">
                    {problem.message}
                  </pre>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="mt-6 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <AdminSearchInput
            label={t("search")}
            onChange={search}
            placeholder={t("searchPlaceholder")}
            revision={revision + resets}
            value={requested.query}
          />
          <AdminFilterSelect
            label={t("statusFilter")}
            onChange={(status) => apply({ status })}
            options={blogAdminVisibilitySchema.options.map((value) => ({
              value,
              label: t(`visibility.${value}`),
            }))}
            value={requested.status}
          />
          {requested.query || requested.status ? (
            <Button onClick={reset} size="sm" type="button" variant="ghost">
              {t("reset")}
              <X aria-hidden className="size-3.5" />
            </Button>
          ) : null}
        </div>

        {data === null && !error ? (
          <p className="sr-only" role="status">
            {t("loading")}
          </p>
        ) : null}

        {error ? (
          <AdminError>{errorMessage(error, t("loadFailed"))}</AdminError>
        ) : (
          <AdminDataTable
            busy={busy}
            columns={columns}
            empty={view.query || view.status ? t("noMatches") : t("empty")}
            getRowId={(article) => article.articleId}
            onPage={(page) => apply({ page })}
            onPageSize={(pageSize) => apply({ pageSize })}
            page={requested.page}
            pageSize={requested.pageSize}
            rows={data?.items ?? null}
            total={data?.total ?? 0}
          />
        )}
      </div>
    </>
  );
}
