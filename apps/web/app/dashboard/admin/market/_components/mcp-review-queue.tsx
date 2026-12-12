"use client";

import * as React from "react";
import { CheckCircle2, ExternalLink, Loader2, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { useAdminOverview } from "../../_components/admin-overview-context";
import { AdminPagination } from "../../_components/admin-pagination";
import {
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminList,
  AdminLoading,
} from "../../_components/admin-ui";
import { useAdminListView } from "../../_components/use-admin-list-view";
import { useAdminPage } from "../../_components/use-admin-page";
import {
  changeQueueView,
  parseQueueView,
  queueViewSearch,
} from "../../../../../lib/admin-queue-query";
import {
  listMarketReviewQueue,
  publishMarketSubmission,
  rejectMarketSubmission,
} from "../../../../../lib/market-admin";

const queueViewCodec = {
  parse: parseQueueView,
  toSearch: queueViewSearch,
  change: changeQueueView,
};

const CRITICAL_FLAG = /pipe-to-shell|sudo|base64-exec|internal-address/;

function flagLabel(flag: string, t: ReturnType<typeof useTranslations>) {
  const map: Record<string, string> = {
    "command:pipe-to-shell": t("flags.pipeToShell"),
    "command:sudo": t("flags.sudo"),
    "command:eval": t("flags.eval"),
    "command:base64-exec": t("flags.base64Exec"),
    "command:chmod-exec": t("flags.chmodExec"),
    "endpoint:internal-address": t("flags.internalAddress"),
  };
  return map[flag] ?? flag;
}

function relativeTime(iso: string, t: ReturnType<typeof useTranslations>) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return t("relativeTime.justNow");
  if (mins < 60) return t("relativeTime.minutes", { count: mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("relativeTime.hours", { count: hours });
  return t("relativeTime.days", { count: Math.round(hours / 24) });
}

/**
 * The MCP market's flagged-submission queue, a page at a time. The page and its
 * size live in the address.
 */
export function McpReviewQueue() {
  const t = useTranslations("dashboardAdmin");
  // `view` is what the address shows and what is loaded; `requested` is what the
  // footer shows and changes.
  const { view, requested, pending, go, apply } =
    useAdminListView(queueViewCodec);
  const fetch = React.useCallback(() => listMarketReviewQueue(view), [view]);
  const { data, busy, error, reload } = useAdminPage({
    page: view.page,
    fetch,
    // A change already on its way wins; its own load follows.
    onPastEnd: (lastPage) => {
      if (!pending.current) go({ ...view, page: lastPage });
    },
  });
  // The entries being decided, and those decided that the page still shows.
  const [decisions, setDecisions] = React.useState<
    ReadonlyMap<string, "running" | "done">
  >(new Map());
  const [seenData, setSeenData] = React.useState(data);
  if (seenData !== data) {
    // A new page: what it still lists can be decided again.
    setSeenData(data);
    setDecisions(
      new Map([...decisions].filter(([, state]) => state === "running")),
    );
  }
  // The identifier of the last decision that failed.
  const [failed, setFailed] = React.useState<string | null>(null);
  const { refresh: refreshOverview } = useAdminOverview();

  const loadError = error
    ? (error as { status?: number }).status === 403
      ? t("errors.forbidden")
      : t("errors.loadFailed")
    : null;

  async function act(identifier: string, action: "publish" | "reject") {
    const mark = (state: "running" | "done" | null) =>
      setDecisions((prev) => {
        const next = new Map(prev);
        if (state) next.set(identifier, state);
        else next.delete(identifier);
        return next;
      });
    setFailed(null);
    mark("running");
    try {
      if (action === "publish") {
        await publishMarketSubmission(identifier);
      } else {
        await rejectMarketSubmission(identifier);
      }
    } catch {
      setFailed(identifier);
      mark(null);
      return;
    }
    // Stays busy: the reload takes the entry away.
    mark("done");
    refreshOverview();
    void reload();
  }

  return (
    <div>
      <AdminHeader description={t("description")} title={t("heading")} />

      {failed !== null ? (
        <AdminError className="mt-6">
          {t("errors.actionFailed", { identifier: failed })}
        </AdminError>
      ) : null}

      {loadError ? (
        <AdminError
          action={
            <Button
              onClick={() => void reload()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("retry")}
            </Button>
          }
          className="mt-6"
        >
          {loadError}
        </AdminError>
      ) : data === null ? (
        <AdminLoading className="mt-4">{t("loading")}</AdminLoading>
      ) : (
        <div className="mt-6 space-y-4">
          {data.items.length === 0 ? (
            <AdminEmpty done>{t("empty")}</AdminEmpty>
          ) : (
            <div aria-busy={busy} className={cn(busy && "opacity-60")}>
              <AdminList>
                {data.items.map((item) => {
                  const critical = item.flags.some((flag) =>
                    CRITICAL_FLAG.test(flag),
                  );
                  const isBusy = decisions.has(item.identifier);
                  return (
                    <div
                      key={item.identifier}
                      className={`flex flex-col gap-3 border-l-[3px] p-5 sm:flex-row sm:items-start sm:justify-between ${
                        critical ? "border-l-destructive" : "border-l-amber-500"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="font-medium">{item.name}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {item.identifier}
                          </code>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          {item.repoUrl ? (
                            <a
                              className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                              href={item.repoUrl}
                              rel="noreferrer"
                              target="_blank"
                            >
                              {item.repoUrl.replace(/^https?:\/\//, "")}
                              <ExternalLink className="size-3" />
                            </a>
                          ) : null}
                          {item.transport ? (
                            <span>{item.transport}</span>
                          ) : null}
                          {item.submittedBy ? (
                            <span>
                              {t("submittedBy", { name: item.submittedBy })}
                            </span>
                          ) : null}
                          <span>{relativeTime(item.createdAt, t)}</span>
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {item.flags.map((flag) => (
                            <Badge
                              key={flag}
                              variant={
                                CRITICAL_FLAG.test(flag)
                                  ? "destructive"
                                  : "secondary"
                              }
                            >
                              ⚠ {flagLabel(flag, t)}
                            </Badge>
                          ))}
                        </div>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          disabled={isBusy}
                          onClick={() => void act(item.identifier, "publish")}
                          size="sm"
                        >
                          {isBusy ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <CheckCircle2 className="size-4" />
                          )}
                          {t("approve")}
                        </Button>
                        <Button
                          disabled={isBusy}
                          onClick={() => void act(item.identifier, "reject")}
                          size="sm"
                          variant="outline"
                        >
                          <XCircle className="size-4" />
                          {t("reject")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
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

      <p className="mt-6 text-xs text-muted-foreground">
        {t.rich("footer", {
          code: (chunks) => (
            <code className="rounded bg-muted px-1 py-0.5">{chunks}</code>
          ),
        })}
      </p>
    </div>
  );
}
