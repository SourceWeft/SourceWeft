"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, BadgeCheck, Ban, ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { AdminUserDetailResponse } from "@sourceweft/contracts";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sourceweft/ui-web/components/ui/table";

import { getAdminUser } from "../../../../../lib/admin-users";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import {
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminList,
  AdminLoading,
} from "../../_components/admin-ui";
import { RevokeAgain } from "./revoke-again";
import { SuspendDialog } from "./suspend-dialog";

/** The sign-in providers with a display name; any other shows its own id. */
const SIGN_IN_PROVIDERS = ["credential", "google", "github", "apple"] as const;

/** One registered user's record, with suspending and restoring it. */
export function UserDetailAdmin({ userId }: { userId: string }) {
  // Keyed so another user starts from nothing: no record, error, or pending
  // answer of the previous one carries over.
  return <UserRecord key={userId} userId={userId} />;
}

function UserRecord({ userId }: { userId: string }) {
  const t = useTranslations("dashboardAdminUsers");
  const [detail, setDetail] = React.useState<AdminUserDetailResponse | null>(
    null,
  );
  const [failure, setFailure] = React.useState<
    { notFound: true } | { notFound: false; message: string } | null
  >(null);

  const load = React.useCallback(async () => {
    setFailure(null);
    try {
      setDetail(await getAdminUser(userId));
    } catch (caught) {
      setFailure(
        (caught as { status?: number } | null)?.status === 404
          ? { notFound: true }
          : {
              notFound: false,
              message: errorMessage(caught, t("detail.loadFailed")),
            },
      );
    }
  }, [userId, t]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <Link
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        href="/dashboard/admin/users"
      >
        <ArrowLeft aria-hidden className="size-4" />
        {t("detail.back")}
      </Link>

      {failure?.notFound ? (
        <AdminEmpty>{t("detail.notFound")}</AdminEmpty>
      ) : failure ? (
        <AdminError
          action={
            <Button onClick={() => void load()} size="sm" variant="outline">
              {t("retry")}
            </Button>
          }
        >
          {failure.message}
        </AdminError>
      ) : detail === null ? (
        <AdminLoading>{t("detail.loading")}</AdminLoading>
      ) : (
        <UserSections detail={detail} onChange={setDetail} />
      )}
    </div>
  );
}

function UserSections({
  detail,
  onChange,
}: {
  detail: AdminUserDetailResponse;
  onChange: (detail: AdminUserDetailResponse) => void;
}) {
  const t = useTranslations("dashboardAdminUsers");
  const locale = useLocale();
  const { user, signInMethods, lastSeenAt, teams, billing, suspension } =
    detail;
  const [revoking, setRevoking] = React.useState(false);

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
  const formatNumber = (value: number) =>
    new Intl.NumberFormat(locale).format(value);
  const formatDelta = (value: number) =>
    new Intl.NumberFormat(locale, { signDisplay: "exceptZero" }).format(value);
  // A billing row can outlive the membership; its team then shows as an id.
  const teamName = (teamId: string) =>
    teams.find((team) => team.teamId === teamId)?.name ?? teamId;
  const providerName = (id: string) => {
    const known = SIGN_IN_PROVIDERS.find((provider) => provider === id);
    return known ? t(`detail.providers.${known}`) : id;
  };

  const profile: [string, React.ReactNode][] = [
    [t("columns.email"), user.email],
    [t("detail.name"), user.name ?? "—"],
    [t("detail.username"), user.username ?? "—"],
    [
      t("detail.userId"),
      <span className="font-mono text-xs" key="id">
        {user.id}
      </span>,
    ],
    [t("columns.registered"), formatDate(user.createdAt)],
    [
      t("detail.emailStatus"),
      user.emailVerified ? (
        <Badge className="gap-1" key="verified" variant="secondary">
          <BadgeCheck className="size-3" />
          {t("verified")}
        </Badge>
      ) : (
        t("detail.unverified")
      ),
    ],
    [
      t("detail.role"),
      user.isAdmin ? (
        <Badge className="gap-1" key="admin" variant="outline">
          <ShieldCheck className="size-3" />
          {t("admin")}
        </Badge>
      ) : (
        t("detail.notAdmin")
      ),
    ],
    [t("detail.lastSeen"), lastSeenAt ? formatDate(lastSeenAt) : "—"],
  ];

  return (
    <>
      <AdminHeader
        actions={
          // An admin cannot be suspended, but one suspended before joining the
          // admin list can still be restored (Issue #783). `!= null` so an older
          // response without the field does not read as suspended.
          user.isAdmin && suspension == null ? null : (
            <SuspendDialog
              disabled={revoking}
              onDone={onChange}
              paid={
                billing?.accounts.some(
                  (account) => account.planFamily !== "individual_free",
                ) ?? false
              }
              suspended={suspension != null}
              userId={user.id}
              userLabel={user.email}
            />
          )
        }
        title={
          // The title can be a long email with nowhere to break.
          <span className="break-words">
            {user.name ?? user.username ?? user.email}
          </span>
        }
      />

      {suspension ? (
        <section
          aria-label={t("suspension.heading")}
          className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm"
        >
          <h2 className="flex items-center gap-2 font-semibold text-destructive">
            <Ban aria-hidden className="size-4 shrink-0" />
            {t("suspension.heading")}
          </h2>
          <dl className="grid gap-1 sm:grid-cols-[12rem_1fr]">
            <dt className="text-muted-foreground">{t("suspension.reason")}</dt>
            <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">
              {suspension.reason}
            </dd>
            <dt className="text-muted-foreground">{t("suspension.by")}</dt>
            <dd className="min-w-0 break-all font-mono text-xs">
              {suspension.suspendedBy}
            </dd>
            <dt className="text-muted-foreground">{t("suspension.at")}</dt>
            <dd className="min-w-0">{formatDate(suspension.createdAt)}</dd>
          </dl>
          {user.isAdmin ? null : (
            <RevokeAgain
              onDone={onChange}
              onPendingChange={setRevoking}
              pending={revoking}
              reason={suspension.reason}
              userId={user.id}
            />
          )}
        </section>
      ) : null}

      <Section title={t("detail.profile")}>
        <AdminList>
          {profile.map(([label, value]) => (
            <dl
              className="grid gap-1 px-4 py-2.5 text-sm sm:grid-cols-[12rem_1fr]"
              key={label}
            >
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </dl>
          ))}
        </AdminList>
      </Section>

      <Section title={t("detail.signInMethods")}>
        {signInMethods.length === 0 ? (
          <AdminEmpty className="py-6">
            {t("detail.noSignInMethods")}
          </AdminEmpty>
        ) : (
          <div className="flex flex-wrap gap-1">
            {signInMethods.map((id) => (
              <Badge key={id} variant="secondary">
                {providerName(id)}
              </Badge>
            ))}
          </div>
        )}
      </Section>

      <Section title={t("detail.teams")}>
        {teams.length === 0 ? (
          <AdminEmpty className="py-6">{t("detail.noTeams")}</AdminEmpty>
        ) : (
          <DataTable
            columns={[
              t("detail.team"),
              t("detail.teamKind"),
              t("detail.teamRole"),
            ]}
            rows={teams.map((team) => ({
              key: team.teamId,
              cells: [
                team.name,
                t(`detail.kinds.${team.kind}`),
                // The stored role id, as the database has it.
                team.role,
              ],
            }))}
          />
        )}
      </Section>

      {billing ? (
        <>
          <Section title={t("detail.billingAccounts")}>
            {billing.accounts.length === 0 ? (
              <AdminEmpty className="py-6">
                {t("detail.noBillingAccounts")}
              </AdminEmpty>
            ) : (
              <DataTable
                columns={[
                  t("detail.team"),
                  t("detail.plan"),
                  t("detail.monthlyCredits"),
                  t("detail.addOnCredits"),
                  t("detail.reserved"),
                  t("detail.consumed"),
                  t("detail.cycleEnd"),
                ]}
                rows={billing.accounts.map((account) => ({
                  key: account.teamId,
                  cells: [
                    teamName(account.teamId),
                    t(`detail.plans.${account.planFamily}`),
                    formatNumber(account.monthlyCreditsBalance),
                    formatNumber(account.addOnCreditsBalance),
                    formatNumber(account.creditsReserved),
                    formatNumber(account.creditsConsumedThisCycle),
                    formatDate(account.cycleEndAt),
                  ],
                }))}
              />
            )}
          </Section>

          <Section title={t("detail.ledger")}>
            {billing.ledger.length === 0 ? (
              <AdminEmpty className="py-6">{t("detail.noLedger")}</AdminEmpty>
            ) : (
              <DataTable
                columns={[
                  t("detail.time"),
                  t("detail.team"),
                  t("detail.event"),
                  t("detail.feature"),
                  t("detail.change"),
                  t("detail.balanceAfter"),
                ]}
                rows={billing.ledger.map((entry) => ({
                  key: entry.id,
                  cells: [
                    formatDate(entry.createdAt),
                    teamName(entry.teamId),
                    entry.eventType,
                    entry.feature,
                    // Not every line counts credits, so the unit goes along.
                    `${formatDelta(entry.delta)} ${entry.unitType}`,
                    formatNumber(entry.balanceAfter),
                  ],
                }))}
              />
            )}
          </Section>
        </>
      ) : null}
    </>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

function DataTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: { key: string; cells: React.ReactNode[] }[];
}) {
  return (
    <div className="overflow-hidden rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column) => (
              <TableHead className="first:px-4" key={column}>
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              {row.cells.map((cell, index) => (
                <TableCell
                  className="whitespace-nowrap py-3 first:px-4"
                  key={columns[index]}
                >
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
