"use client";

import * as React from "react";
import {
  ExternalLink,
  Loader2,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import { Switch } from "@sourceweft/ui-web/components/ui/switch";
import { Textarea } from "@sourceweft/ui-web/components/ui/textarea";
import { cn } from "@sourceweft/ui-web/lib/utils";

import {
  changeCollectionsView,
  collectionsViewSearch,
  parseCollectionsView,
} from "../../../../../lib/admin-collections-query";
import {
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminList,
  AdminLoading,
} from "../../_components/admin-ui";
import { AdminPagination } from "../../_components/admin-pagination";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { useAdminPage } from "../../_components/use-admin-page";
import {
  createSkillCollection,
  deleteSkillCollection,
  listSkillCollections,
  setSkillCollectionItems,
  updateSkillCollection,
  type SkillCollectionAdmin,
} from "../../../../../lib/skill-market-admin";

const collectionsViewCodec = {
  parse: parseCollectionsView,
  toSearch: collectionsViewSearch,
  change: changeCollectionsView,
};

/** Slugs typed one per line (commas too), blanks dropped, order kept. */
export function parseCollectionSlugs(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]+/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}

/** The server's own message, or ours; `t` is `dashboardSkillsMarket`. */
function errorMessage(error: unknown, t: ReturnType<typeof useTranslations>) {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message
    ? message
    : t("collections.failed");
}

/**
 * One collection: its title, summary, position and published switch, and its
 * skills as slugs in order. Each part saves on its own button, so fixing a
 * typo in the title never re-sends the skill list.
 */
function CollectionEditor({
  collection,
  onChange,
  onDeleted,
}: {
  collection: SkillCollectionAdmin;
  onChange: (next: SkillCollectionAdmin) => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("dashboardSkillsMarket");
  const [title, setTitle] = React.useState(collection.title);
  const [summary, setSummary] = React.useState(collection.summary);
  const [position, setPosition] = React.useState(String(collection.position));
  const [slugs, setSlugs] = React.useState(
    collection.items.map((item) => item.slug).join("\n"),
  );
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);

  async function run(action: () => Promise<SkillCollectionAdmin>) {
    setBusy(true);
    setMessage(null);
    try {
      const next = await action();
      onChange(next);
      setSlugs(next.items.map((item) => item.slug).join("\n"));
      setMessage(t("collections.saved"));
    } catch (error) {
      setMessage(errorMessage(error, t));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMessage(null);
    try {
      await deleteSkillCollection(collection.id);
      // Stays busy: the reload takes the card away.
      onDeleted();
    } catch (error) {
      setMessage(errorMessage(error, t));
      setBusy(false);
    }
  }

  const positionNumber = Number(position);
  return (
    <div className="space-y-4 p-5" data-testid={`collection-${collection.slug}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-medium">{collection.title}</span>
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {collection.slug}
          </code>
          <Badge variant="outline">{t("collections.skillCount", { count: collection.items.length })}</Badge>
          {collection.published ? (
            <a
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              href={`/skills/collections/${encodeURIComponent(collection.slug)}`}
              rel="noreferrer noopener"
              target="_blank"
            >
              {t("collections.view")}
              <ExternalLink className="size-3" />
            </a>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              aria-label={t("collections.publishedLabel")}
              checked={collection.published}
              disabled={busy}
              onCheckedChange={(checked) =>
                void run(() =>
                  updateSkillCollection(collection.id, {
                    published: Boolean(checked),
                  }),
                )
              }
            />
            {t("collections.publishedLabel")}
          </label>
          <Button
            disabled={busy}
            onClick={() => {
              if (window.confirm(
                  t("collections.confirmDelete", { title: collection.title }),
                )) {
                void remove();
              }
            }}
            size="sm"
            variant="outline"
          >
            <Trash2 className="size-4" />
            {t("collections.delete")}
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
        <Input
          aria-label={t("collections.titleLabel")}
          disabled={busy}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t("collections.titleLabel")}
          value={title}
        />
        <Input
          aria-label={t("collections.positionLabel")}
          disabled={busy}
          inputMode="numeric"
          onChange={(event) => setPosition(event.target.value)}
          placeholder={t("collections.positionLabel")}
          value={position}
        />
        <Textarea
          aria-label={t("collections.summaryLabel")}
          className="sm:col-span-2"
          disabled={busy}
          maxLength={500}
          onChange={(event) => setSummary(event.target.value)}
          placeholder={t("collections.summaryLabel")}
          rows={2}
          value={summary}
        />
      </div>
      <Button
        disabled={
          busy ||
          !title.trim() ||
          !Number.isInteger(positionNumber) ||
          positionNumber < 0
        }
        onClick={() =>
          void run(() =>
            updateSkillCollection(collection.id, {
              title: title.trim(),
              summary: summary.trim(),
              position: positionNumber,
            }),
          )
        }
        size="sm"
      >
        <Save className="size-4" />
        {t("collections.save")}
      </Button>

      <div className="space-y-2">
        <Textarea
          aria-label={t("collections.skillsLabel")}
          className="font-mono text-xs"
          disabled={busy}
          onChange={(event) => setSlugs(event.target.value)}
          placeholder={t("collections.skillsLabel")}
          rows={Math.min(12, Math.max(3, collection.items.length + 1))}
          value={slugs}
        />
        {collection.items.some((item) => !item.public) ? (
          <p className="text-xs text-muted-foreground">
            {collection.items
              .filter((item) => !item.public)
              .map((item) =>
                t("collections.notPublicItem", { slug: item.slug }),
              )
              .join(t("updates.listSeparator"))}
          </p>
        ) : null}
        <Button
          disabled={busy}
          onClick={() =>
            void run(() =>
              setSkillCollectionItems(
                collection.id,
                parseCollectionSlugs(slugs),
              ),
            )
          }
          size="sm"
          variant="outline"
        >
          <Save className="size-4" />
          {t("collections.saveSkills")}
        </Button>
      </div>

      {message ? (
        <p className="text-xs text-muted-foreground" role="status">
          {busy ? <Loader2 className="mr-1 inline size-3 animate-spin" /> : null}
          {message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The market admin's editorial collections, a page at a time: create one, edit
 * its text and skills, publish it to the public directory, delete it. The page
 * and its size live in the address.
 */
export function SkillCollectionsAdmin() {
  const t = useTranslations("dashboardSkillsMarket");
  // `view` is what the address shows and what is loaded; `requested` is what the
  // footer shows and changes.
  const { view, requested, pending, go, apply } =
    useAdminListView(collectionsViewCodec);

  const fetch = React.useCallback(() => listSkillCollections(view), [view]);
  // `reload` loads what is asked for when it is called, so an action that
  // finishes after the page changed reloads the new one.
  const { data, busy, error, reload, update } = useAdminPage({
    page: view.page,
    fetch,
    // A change already on its way wins; its own load follows.
    onPastEnd: (lastPage) => {
      if (!pending.current) go({ ...view, page: lastPage });
    },
  });

  const [slug, setSlug] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createdTitle, setCreatedTitle] = React.useState<string | null>(null);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);
    setCreatedTitle(null);
    try {
      const created = await createSkillCollection({
        slug: slug.trim(),
        title: title.trim(),
      });
      setSlug("");
      setTitle("");
      setCreatedTitle(created.title);
      void reload();
    } catch (caught) {
      setCreateError(errorMessage(caught, t));
    } finally {
      setCreating(false);
    }
  }

  /** A saved card, in place; one no longer on the page shown is not added. */
  const replace = (next: SkillCollectionAdmin) =>
    update((current) => ({
      ...current,
      items: current.items.map((entry) =>
        entry.id === next.id ? next : entry,
      ),
    }));

  const loadError = error
    ? (error as { status?: number }).status === 403
      ? t("collections.forbidden")
      : t("collections.loadFailed")
    : null;

  return (
    <div>
      <AdminHeader description={t("collections.intro")} title={t("collections.title")} />

      <form
        className="mt-6 flex flex-col gap-2 rounded-xl border p-4 sm:flex-row sm:items-end"
        onSubmit={(event) => void create(event)}
      >
        <div className="flex-1 space-y-1">
          <p className="text-xs font-medium">{t("collections.newTitle")}</p>
          <Input
            aria-label={t("collections.slugLabel")}
            disabled={creating}
            maxLength={64}
            onChange={(event) => setSlug(event.target.value)}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            placeholder={t("collections.slugPlaceholder")}
            title={t("collections.slugHint")}
            value={slug}
          />
        </div>
        <Input
          aria-label={t("collections.titleLabel")}
          className="flex-1"
          disabled={creating}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t("collections.titleLabel")}
          value={title}
        />
        <Button
          disabled={creating || !slug.trim() || !title.trim()}
          size="sm"
          type="submit"
        >
          {creating ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Plus className="size-4" />
          )}
          {t("collections.create")}
        </Button>
      </form>

      {createError ? (
        <AdminError className="mt-6">{createError}</AdminError>
      ) : null}
      {createdTitle !== null ? (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          {t("collections.created", { title: createdTitle })}
        </p>
      ) : null}

      {loadError ? (
        <AdminError className="mt-6">{loadError}</AdminError>
      ) : data === null ? (
        <AdminLoading className="mt-4">{t("collections.loading")}</AdminLoading>
      ) : (
        <div className="mt-6 space-y-4">
          {data.total === 0 ? (
            <AdminEmpty>{t("collections.empty")}</AdminEmpty>
          ) : (
            <div aria-busy={busy} className={cn(busy && "opacity-60")}>
              <AdminList>
                {data.items.map((collection) => (
                  <CollectionEditor
                    collection={collection}
                    key={collection.id}
                    onChange={replace}
                    onDeleted={() => void reload()}
                  />
                ))}
              </AdminList>
            </div>
          )}
          <AdminPagination
            busy={busy}
            onPage={(page) => apply({ page })}
            onPageSize={(pageSize) => apply({ pageSize })}
            page={requested.page}
            pageSize={requested.pageSize}
            total={data.total}
            visibleRowCount={data.items.length}
          />
        </div>
      )}
    </div>
  );
}
