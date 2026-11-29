"use client";

import * as React from "react";
import Link from "next/link";
import { BadgeCheck, Ban, Loader2, Search, ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { AdminUserSummary } from "@sourceweft/contracts";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sourceweft/ui-web/components/ui/table";

import { listAdminUsers } from "../../../../../lib/admin-users";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import {
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminLoading,
} from "../../_components/admin-ui";

/** How long the search box waits after typing stops before it reloads. */
export const USERS_SEARCH_DEBOUNCE_MS = 300;

/** Every registered user as one table row; a row opens the user's own page. */
export function UsersAdmin() {
  const t = useTranslations("dashboardAdminUsers");
  const locale = useLocale();
  const [query, setQuery] = React.useState("");
  // The search the list is showing, which the box debounces into.
  const [search, setSearch] = React.useState("");
  const [users, setUsers] = React.useState<AdminUserSummary[] | null>(null);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The latest load; an older one that answers after it is dropped.
  const request = React.useRef(0);

  const load = React.useCallback(
    async (q: string, from: string | null) => {
      const id = ++request.current;
      if (from) {
        setLoadingMore(true);
      } else {
        // A fresh first page drops the old rows and their cursor together.
        setUsers(null);
        setCursor(null);
      }
      setError(null);
      try {
        const page = await listAdminUsers({
          query: q || undefined,
          cursor: from ?? undefined,
        });
        // A newer search or reload answered first: drop this page.
        if (id !== request.current) return;
        setUsers((current) =>
          from ? [...(current ?? []), ...page.items] : page.items,
        );
        setCursor(page.nextCursor);
      } catch (caught) {
        if (id !== request.current) return;
        setError(errorMessage(caught, t("loadFailed")));
        // A first page that failed shows the error in place of the table.
        if (!from) setUsers([]);
      } finally {
        if (id === request.current) setLoadingMore(false);
      }
    },
    [t],
  );

  // The applied search drives loading; the initial empty search loads at once.
  React.useEffect(() => {
    void load(search, null);
  }, [search, load]);

  // Debounce the box into the applied search, resetting the page each time.
  React.useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === search) return;
    const handle = setTimeout(
      () => setSearch(trimmed),
      USERS_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(handle);
  }, [query, search]);

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));

  const retry = (
    <Button
      onClick={() => void load(search, null)}
      size="sm"
      variant="outline"
    >
      {t("retry")}
    </Button>
  );

  return (
    <div className="space-y-6">
      <AdminHeader description={t("description")} title={t("heading")} />

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
        <Input
          aria-label={t("search")}
          className="h-8 pl-8 text-sm"
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("searchPlaceholder")}
          value={query}
        />
      </div>

      {users === null ? (
        <AdminLoading>{t("loading")}</AdminLoading>
      ) : error && users.length === 0 ? (
        <AdminError action={retry}>{error}</AdminError>
      ) : users.length === 0 ? (
        <AdminEmpty>{t("empty")}</AdminEmpty>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="px-4">{t("columns.email")}</TableHead>
                  <TableHead>{t("columns.name")}</TableHead>
                  <TableHead>{t("columns.registered")}</TableHead>
                  <TableHead className="px-4">{t("columns.marks")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell className="w-1/2 max-w-0 px-4 py-3">
                      <Link
                        className="block min-w-48 truncate font-medium hover:underline"
                        href={`/dashboard/admin/users/${user.id}`}
                      >
                        {user.email}
                      </Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <span className="block max-w-44 truncate">
                        {user.name ?? user.username ?? "—"}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(user.createdAt)}
                    </TableCell>
                    <TableCell className="px-4">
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
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {error ? (
            <AdminError
              action={
                <Button
                  onClick={() => void load(search, cursor)}
                  size="sm"
                  variant="outline"
                >
                  {t("retry")}
                </Button>
              }
            >
              {error}
            </AdminError>
          ) : null}

          {cursor ? (
            <Button
              disabled={loadingMore}
              onClick={() => void load(search, cursor)}
              size="sm"
              variant="outline"
            >
              {loadingMore ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t("loadMore")}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
