"use client";

import * as React from "react";
import Link from "next/link";
import { BadgeCheck, Ban, ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type {
  AdminUserListItem,
  AdminUserListResponse,
  AdminUserSort,
} from "@sourceweft/contracts";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import { listAdminUsers } from "../../../../../lib/admin-users";
import {
  changeUsersView,
  parseUsersView,
  usersViewSearch,
} from "../../../../../lib/admin-users-query";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import {
  AdminDataTable,
  type AdminColumn,
} from "../../_components/admin-data-table";
import { AdminError, AdminHeader } from "../../_components/admin-ui";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { UsersToolbar } from "./users-toolbar";

const usersViewCodec = {
  parse: parseUsersView,
  toSearch: usersViewSearch,
  change: changeUsersView,
};

/**
 * Every registered user, a page at a time; an email opens the user's own page.
 * What is shown (page, sort, search, filters) lives in the address.
 */
export function UsersAdmin() {
  const t = useTranslations("dashboardAdminUsers");
  const locale = useLocale();
  // `view` is what the address shows and what is loaded; `requested` is what the
  // controls show and change.
  const { view, requested, revision, pending, go, apply } =
    useAdminListView(usersViewCodec);

  const [data, setData] = React.useState<AdminUserListResponse | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  // The latest load; an older one that answers after it is dropped.
  const request = React.useRef(0);

  const load = React.useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const response = await listAdminUsers(view);
      if (id !== request.current) return;
      const lastPage = Math.ceil(response.total / response.pageSize);
      // Past the end (an old link, or fewer users now): stay busy and move to
      // the last page rather than show an empty one.
      if (response.items.length === 0 && lastPage > 0 && view.page > lastPage) {
        // A change already on its way wins; its own load follows.
        if (!pending.current) go({ ...view, page: lastPage });
        return;
      }
      setData(response);
    } catch (caught) {
      if (id !== request.current) return;
      setError(errorMessage(caught, t("loadFailed")));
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

  const columns = React.useMemo<AdminColumn<AdminUserListItem>[]>(() => {
    const dateTime = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const date = (value: string | null) => (
      <span className="whitespace-nowrap text-xs text-muted-foreground">
        {value ? dateTime.format(new Date(value)) : t("neverActive")}
      </span>
    );
    return [
      {
        // The header sorts by email, which is what leads each cell.
        id: "email",
        header: t("columns.user"),
        sortable: true,
        // Takes the room that is left, but never less than 12rem plus padding:
        // on a phone the table scrolls. The floor has to be on the cell, as
        // `max-w-0` ignores what is inside it.
        className: "w-1/2 max-w-0 min-w-56 px-4",
        cell: (user) => (
          <>
            <Link
              className="block truncate font-medium hover:underline"
              href={`/dashboard/admin/users/${user.id}`}
            >
              {user.email}
            </Link>
            <span className="block truncate text-xs text-muted-foreground">
              {user.name ?? user.username}
            </span>
          </>
        ),
      },
      {
        id: "createdAt",
        header: t("columns.registered"),
        sortable: true,
        cell: (user) => date(user.createdAt),
      },
      {
        id: "lastSeenAt",
        header: t("columns.lastActive"),
        sortable: true,
        cell: (user) => date(user.lastSeenAt),
      },
      {
        id: "marks",
        header: t("columns.marks"),
        className: "px-4",
        cell: (user) => (
          <span className="flex flex-wrap gap-1">
            {user.suspended ? (
              <Badge className="gap-1" variant="destructive">
                <Ban className="size-3" />
                {t("suspended")}
              </Badge>
            ) : null}
            {user.emailVerified ? (
              <Badge className="gap-1" variant="secondary">
                <BadgeCheck className="size-3" />
                {t("verified")}
              </Badge>
            ) : null}
            {user.isAdmin ? (
              <Badge className="gap-1" variant="outline">
                <ShieldCheck className="size-3" />
                {t("admin")}
              </Badge>
            ) : null}
          </span>
        ),
      },
    ];
  }, [locale, t]);

  const sortBy = (id: string) => {
    const sort = id as AdminUserSort;
    const first = sort === "email" ? "asc" : "desc";
    const flipped = requested.order === "asc" ? "desc" : "asc";
    apply({ sort, order: sort === requested.sort ? flipped : first });
  };

  return (
    <div className="space-y-6">
      <AdminHeader description={t("description")} title={t("heading")} />

      <div className="space-y-4">
        <UsersToolbar
          billingAvailable={data?.billingAvailable ?? false}
          onChange={apply}
          revision={revision}
          view={requested}
        />

        {data === null && !error ? (
          <p className="sr-only" role="status">
            {t("loading")}
          </p>
        ) : null}

        {error ? (
          <AdminError
            action={
              <Button onClick={() => void load()} size="sm" variant="outline">
                {t("retry")}
              </Button>
            }
          >
            {error}
          </AdminError>
        ) : (
          <AdminDataTable
            busy={busy}
            columns={columns}
            empty={t("empty")}
            getRowId={(user) => user.id}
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
    </div>
  );
}
