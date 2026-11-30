"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type {
  AdminPageSize,
  ListRecentSkillMarketEventsResponse,
  ListSkillMarketAdminSkillsResponse,
  SkillMarketAdminSkill,
  SkillMarketAdminSkillSort,
} from "@sourceweft/contracts";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { cn } from "@sourceweft/ui-web/lib/utils";

import {
  changeSkillsView,
  parseSkillsView,
  skillsViewSearch,
} from "../../../../../lib/admin-skills-query";
import {
  errorMessage,
  listSkillMarketAdminSkills,
  listSkillMarketEvents,
  reinferAllSkillCategories,
} from "../../../../../lib/skill-market-audit";
import {
  AdminDataTable,
  type AdminColumn,
} from "../../_components/admin-data-table";
import { AdminPagination } from "../../_components/admin-pagination";
import {
  AdminError,
  AdminHeader,
  AdminLoading,
} from "../../_components/admin-ui";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { SkillAllToolbar } from "./skill-all-toolbar";
import {
  formatEventTime,
  SkillMarketEventList,
} from "./skill-market-event-list";

const skillsViewCodec = {
  parse: parseSkillsView,
  toSearch: skillsViewSearch,
  change: changeSkillsView,
};

function StandingBadge({ skill }: { skill: SkillMarketAdminSkill }) {
  const t = useTranslations("dashboardSkillsMarketAdmin");
  if (skill.listingHoldBy === "admin") {
    return <Badge variant="destructive">{t("all.heldByAdmin")}</Badge>;
  }
  if (skill.listingHoldBy === "owner") {
    return <Badge variant="outline">{t("all.heldByOwner")}</Badge>;
  }
  return skill.visibility === "public" ? (
    <Badge variant="secondary">{t("all.public")}</Badge>
  ) : (
    <Badge variant="outline">{t("all.notListed")}</Badge>
  );
}

function SkillMarks({ skill }: { skill: SkillMarketAdminSkill }) {
  const t = useTranslations("dashboardSkillsMarketAdmin");
  const marks = [
    skill.featured ? t("all.flags.featured") : null,
    skill.verified ? t("all.flags.verified") : null,
    skill.claimed ? t("all.flags.claimed") : null,
  ].filter((mark): mark is string => mark !== null);
  return (
    <span className="flex flex-wrap gap-1">
      {marks.map((mark) => (
        <Badge key={mark} variant="secondary">
          {mark}
        </Badge>
      ))}
      {skill.flagCount > 0 ? (
        <Badge variant="outline">
          {t("all.flagCount", { count: skill.flagCount })}
        </Badge>
      ) : null}
      {skill.openReportCount > 0 ? (
        <Badge variant="destructive">
          {t("all.reportCount", { count: skill.openReportCount })}
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * The collapsible feed of every market event, a page at a time. Its page is not
 * kept in the address, which belongs to the skill list.
 */
function RecentMarketEvents() {
  const t = useTranslations("dashboardSkillsMarketAdmin");
  const [open, setOpen] = React.useState(false);
  const [paging, setPaging] = React.useState<{
    page: number;
    pageSize: AdminPageSize;
  }>({ page: 1, pageSize: 20 });
  const [data, setData] =
    React.useState<ListRecentSkillMarketEventsResponse | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  // The latest load; an older one that answers after it is dropped.
  const request = React.useRef(0);

  const load = React.useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const response = await listSkillMarketEvents(paging);
      if (id !== request.current) return;
      const lastPage = Math.ceil(response.total / response.pageSize);
      // Past the end: stay busy and move to the last page.
      if (
        response.items.length === 0 &&
        lastPage > 0 &&
        paging.page > lastPage
      ) {
        setPaging({ ...paging, page: lastPage });
        return;
      }
      setData(response);
    } catch (caught) {
      if (id !== request.current) return;
      setError(errorMessage(caught, t("events.failed")));
    }
    setBusy(false);
  }, [paging, t]);

  React.useEffect(() => {
    if (!open) return;
    void load();
    return () => {
      request.current += 1;
    };
  }, [open, load]);

  return (
    <section className="rounded-xl border border-border p-4">
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left text-sm font-semibold text-foreground"
        onClick={() => setOpen(!open)}
        type="button"
      >
        {open ? (
          <ChevronDown className="size-4" />
        ) : (
          <ChevronRight className="size-4" />
        )}
        {t("events.feedTitle")}
      </button>
      {open ? (
        <div className="mt-3 space-y-3">
          {error ? (
            <AdminError
              action={
                <Button onClick={() => void load()} size="sm" variant="outline">
                  {t("all.retry")}
                </Button>
              }
            >
              {error}
            </AdminError>
          ) : data === null ? (
            <AdminLoading className="py-2">{t("all.loading")}</AdminLoading>
          ) : (
            <>
              {data.total === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("events.empty")}
                </p>
              ) : (
                <div aria-busy={busy} className={cn(busy && "opacity-60")}>
                  <SkillMarketEventList events={data.items} showSkill />
                </div>
              )}
              <AdminPagination
                busy={busy}
                onPage={(page) => setPaging({ ...paging, page })}
                onPageSize={(pageSize) => {
                  // The menu also reports the size already chosen.
                  if (pageSize !== paging.pageSize) {
                    setPaging({ page: 1, pageSize });
                  }
                }}
                page={paging.page}
                pageSize={paging.pageSize}
                total={data.total}
                visibleRowCount={data.items.length}
              />
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Every community skill, a page at a time, with recent market events (§17.1).
 * What the list shows (page, sort, search, filters) lives in the address.
 */
export function SkillAllAdmin() {
  const t = useTranslations("dashboardSkillsMarketAdmin");
  const locale = useLocale();
  // `view` is what the address shows and what is loaded; `requested` is what the
  // controls show and change.
  const { view, requested, revision, pending, go, apply } =
    useAdminListView(skillsViewCodec);

  const [data, setData] =
    React.useState<ListSkillMarketAdminSkillsResponse | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  // The latest load; an older one that answers after it is dropped.
  const request = React.useRef(0);
  const [reinferring, setReinferring] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const response = await listSkillMarketAdminSkills(view);
      if (id !== request.current) return;
      const lastPage = Math.ceil(response.total / response.pageSize);
      // Past the end (an old link, or fewer skills now): stay busy and move to
      // the last page rather than show an empty one.
      if (response.items.length === 0 && lastPage > 0 && view.page > lastPage) {
        // A change already on its way wins; its own load follows.
        if (!pending.current) go({ ...view, page: lastPage });
        return;
      }
      setData(response);
    } catch (caught) {
      if (id !== request.current) return;
      setError(errorMessage(caught, t("all.failed")));
    }
    setBusy(false);
  }, [view, pending, go, t]);

  React.useEffect(() => {
    void load();
    // After leaving the page, a late answer must not move the address.
    return () => {
      request.current += 1;
    };
  }, [load]);

  const columns = React.useMemo<AdminColumn<SkillMarketAdminSkill>[]>(
    () => [
      {
        // The header sorts by name, which is what leads each cell.
        id: "name",
        header: t("all.columns.skill"),
        sortable: true,
        // Takes the room that is left, but never less than 12rem plus padding:
        // on a phone the table scrolls. The floor has to be on the cell, as
        // `max-w-0` ignores what is inside it.
        className: "w-1/2 max-w-0 min-w-56 px-4",
        cell: (skill) => (
          <div data-testid="admin-skill-row">
            <Link
              className="block truncate font-medium hover:underline"
              href={`/dashboard/skills/${encodeURIComponent(skill.slug)}`}
            >
              {skill.displayName}
            </Link>
            <span className="block truncate text-xs text-muted-foreground">
              <code>{skill.slug}</code>
              {skill.repo ? <span className="ml-2">{skill.repo}</span> : null}
            </span>
          </div>
        ),
      },
      {
        id: "standing",
        header: t("all.columns.standing"),
        cell: (skill) => <StandingBadge skill={skill} />,
      },
      {
        id: "marks",
        header: t("all.columns.marks"),
        cell: (skill) => <SkillMarks skill={skill} />,
      },
      {
        id: "installs",
        header: t("all.columns.installs"),
        sortable: true,
        className: "text-right tabular-nums",
        cell: (skill) => skill.installCount,
      },
      {
        id: "rating",
        header: t("all.columns.rating"),
        sortable: true,
        className: "text-right tabular-nums",
        cell: (skill) =>
          skill.ratingAvg === null
            ? t("all.noRating")
            : t("all.rating", {
                avg: skill.ratingAvg.toFixed(1),
                count: skill.ratingCount,
              }),
      },
      {
        id: "updatedAt",
        header: t("all.columns.updated"),
        sortable: true,
        className: "px-4",
        cell: (skill) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatEventTime(skill.updatedAt, locale)}
          </span>
        ),
      },
    ],
    [locale, t],
  );

  const sortBy = (id: string) => {
    const sort = id as SkillMarketAdminSkillSort;
    const first = sort === "name" ? "asc" : "desc";
    const flipped = requested.order === "asc" ? "desc" : "asc";
    apply({ sort, order: sort === requested.sort ? flipped : first });
  };

  async function reinferAll() {
    if (!window.confirm(t("all.reinferConfirm"))) return;
    setReinferring(true);
    setNotice(null);
    try {
      const result = await reinferAllSkillCategories();
      setNotice(
        t("all.reinferDone", {
          considered: result.considered,
          changed: result.changed,
        }),
      );
    } catch (caught) {
      setNotice(errorMessage(caught, t("all.reinferFailed")));
    } finally {
      setReinferring(false);
    }
  }

  return (
    <div className="space-y-6">
      <AdminHeader
        actions={
          <Button
            disabled={reinferring}
            onClick={() => void reinferAll()}
            size="sm"
            type="button"
            variant="outline"
          >
            {reinferring ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {t("all.reinfer")}
          </Button>
        }
        description={t("all.description")}
        title={t("all.title")}
      />

      <div className="space-y-4">
        {notice ? (
          <p className="rounded-lg border px-4 py-2 text-sm" role="status">
            {notice}
          </p>
        ) : null}

        <SkillAllToolbar
          onChange={apply}
          revision={revision}
          view={requested}
        />

        {data === null && !error ? (
          <p className="sr-only" role="status">
            {t("all.loading")}
          </p>
        ) : null}

        {error ? (
          <AdminError
            action={
              <Button onClick={() => void load()} size="sm" variant="outline">
                {t("all.retry")}
              </Button>
            }
          >
            {error}
          </AdminError>
        ) : (
          <AdminDataTable
            busy={busy}
            columns={columns}
            empty={t("all.empty")}
            getRowId={(skill) => skill.id}
            onPage={(page) => apply({ page })}
            onPageSize={(pageSize) => apply({ pageSize })}
            onSort={sortBy}
            order={requested.order}
            page={requested.page}
            pageSize={requested.pageSize}
            rows={data?.items ?? null}
            sort={requested.sort}
            total={data?.total ?? 0}
          />
        )}
      </div>

      <RecentMarketEvents />
    </div>
  );
}
