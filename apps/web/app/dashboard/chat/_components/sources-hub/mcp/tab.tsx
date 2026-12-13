import { CircleAlert, Loader2 } from "lucide-react";
import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { McpToolSelection, WorkspaceMcpInstall } from "@sourceweft/sdk";
import { Checkbox } from "@sourceweft/ui-web/components/ui/checkbox";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { formatShortRelativeTime } from "../../../../../../lib/relative-time";
import { McpIcon } from "../../../../../_components/site-icons";
import { installStatusMeta } from "../../../../mcp/_components/mcp-install-status";
import { HubEmptyState } from "../components/hub-empty-state";
import { TypeBadge } from "../type-badge";

function McpRow({
  install,
  selectedInstallIds,
  selectedToolIds,
  onSelectionChange,
}: {
  install: WorkspaceMcpInstall;
  selectedInstallIds: string[];
  selectedToolIds: string[];
  onSelectionChange: (selection: McpToolSelection) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("dashboardSourcesHub");
  const selectedInstallSet = useMemo(
    () => new Set(selectedInstallIds),
    [selectedInstallIds],
  );
  const selectedToolSet = useMemo(
    () => new Set(selectedToolIds),
    [selectedToolIds],
  );
  const disabled =
    !install.enabled ||
    !install.webExecutable ||
    install.desktopOnly ||
    (install.authType !== "none" && install.credentialStatus !== "configured");
  const selected = selectedInstallSet.has(install.id);
  const status = installStatusMeta(install);
  const enabledTools = install.tools.filter((tool) => tool.enabled);
  const selectedToolCount = enabledTools.filter((tool) =>
    selectedToolSet.has(tool.id),
  ).length;

  function emit(nextInstallIds: string[], nextToolIds = selectedToolIds) {
    onSelectionChange({
      enabled: nextInstallIds.length > 0 || nextToolIds.length > 0,
      installIds: nextInstallIds,
      toolIds: nextToolIds,
    });
  }

  function toggleInstall() {
    if (disabled) return;
    if (selected) {
      emit(
        selectedInstallIds.filter((id) => id !== install.id),
        selectedToolIds.filter(
          (id) => !enabledTools.some((tool) => tool.id === id),
        ),
      );
      return;
    }
    // Selecting the whole install means "all its tools": drop any of this
    // install's individually-picked tools so the request doesn't carry both
    // installIds:[X] and toolIds:[X's tools] (which double-counts in the tab
    // badge and, because a non-empty toolIds filters the mount, would actually
    // narrow the install back down to just those tools).
    emit(
      [...selectedInstallIds, install.id],
      selectedToolIds.filter(
        (id) => !enabledTools.some((tool) => tool.id === id),
      ),
    );
  }

  function toggleTool(toolId: string) {
    if (disabled || selected) return;
    const nextToolIds = selectedToolSet.has(toolId)
      ? selectedToolIds.filter((id) => id !== toolId)
      : [...selectedToolIds, toolId];
    emit(selectedInstallIds, nextToolIds);
  }

  return (
    <article
      className={cn(
        "rounded-md px-2 py-2 transition-colors",
        selected || selectedToolCount > 0
          ? "bg-primary/5"
          : "hover:bg-accent/60",
        disabled && "opacity-55",
      )}
    >
      <div className="flex items-start gap-2">
        <Checkbox
          checked={selected}
          className="mt-0.5"
          disabled={disabled}
          onCheckedChange={toggleInstall}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <McpIcon
              className={cn(
                "size-3 shrink-0",
                selected ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {install.name}
            </span>
            <TypeBadge
              label={
                install.official
                  ? t("mcp.official")
                  : install.verified
                    ? t("mcp.verified")
                    : t("mcp.unverified")
              }
            />
          </div>
          <p className="mt-0.5 line-clamp-2 text-[10px] leading-4 text-muted-foreground">
            {install.summary}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <TypeBadge label={install.transport.replaceAll("_", " ")} />
            {install.authType !== "none" ? (
              <TypeBadge
                label={
                  install.credentialStatus === "configured"
                    ? t("mcp.authConfigured")
                    : t("mcp.authRequired")
                }
              />
            ) : null}
            {!install.webExecutable || install.desktopOnly ? (
              <TypeBadge label={t("mcp.desktopOnly")} />
            ) : null}
            {!install.enabled ? <TypeBadge label={t("mcp.disabled")} /> : null}
            <span
              className={cn(
                "inline-flex items-center gap-1 text-[10px] text-muted-foreground",
                status.statusKey === "failing" &&
                  "text-amber-700 dark:text-amber-400",
              )}
              data-status={status.statusKey}
              data-testid="hub-mcp-install-status"
              title={install.lastError ?? undefined}
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  status.dotClass,
                )}
              />
              {status.statusKey === "failing"
                ? t("mcp.failing")
                : install.lastTestedAt
                  ? t("mcp.tested", {
                      time: formatShortRelativeTime(
                        install.lastTestedAt,
                        locale,
                      ),
                    })
                  : t("mcp.notTested")}
            </span>
          </div>
        </div>
      </div>

      {enabledTools.length > 0 ? (
        <div className="mt-2 space-y-1 pl-6">
          {enabledTools.slice(0, 8).map((tool) => (
            <label
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-[11px] hover:bg-accent/60",
                (disabled || selected) &&
                  "cursor-not-allowed hover:bg-transparent",
              )}
              key={tool.id}
            >
              <Checkbox
                checked={selected || selectedToolSet.has(tool.id)}
                className="mt-0.5 size-3.5"
                disabled={disabled || selected}
                onCheckedChange={() => toggleTool(tool.id)}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground">
                  {tool.title ?? tool.serverToolName}
                </span>
                {tool.description ? (
                  <span className="line-clamp-1 text-[10px] text-muted-foreground">
                    {tool.description}
                  </span>
                ) : null}
              </span>
              <TypeBadge label={tool.risk} />
            </label>
          ))}
          {enabledTools.length > 8 ? (
            <div className="px-1.5 text-[10px] text-muted-foreground">
              {t("mcp.moreTools", { count: enabledTools.length - 8 })}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function McpTab({
  installs,
  isLoading,
  loadingError,
  onSelectionChange,
  searchQuery,
  selectedInstallIds,
  selectedToolIds,
}: {
  installs: WorkspaceMcpInstall[];
  isLoading: boolean;
  loadingError: string | null;
  onSelectionChange: (selection: McpToolSelection) => void;
  searchQuery: string;
  selectedInstallIds: string[];
  selectedToolIds: string[];
}) {
  const t = useTranslations("dashboardSourcesHub");
  const q = searchQuery.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      q
        ? installs.filter(
            (install) =>
              install.name.toLowerCase().includes(q) ||
              install.summary.toLowerCase().includes(q) ||
              install.tools.some(
                (tool) =>
                  tool.serverToolName.toLowerCase().includes(q) ||
                  (tool.title ?? "").toLowerCase().includes(q) ||
                  (tool.description ?? "").toLowerCase().includes(q),
              ),
          )
        : installs,
    [installs, q],
  );

  // Only take over the whole panel with an error/spinner when there is nothing
  // to show yet. With cached installs already rendered, a background refresh
  // (which toggles isLoading) or a transient error must not blank them out —
  // otherwise the stale-while-revalidate cache is never actually displayed.
  if (loadingError && installs.length === 0) {
    return (
      <HubEmptyState
        description={loadingError}
        icon={CircleAlert}
        title={t("mcp.loadError")}
      />
    );
  }

  if (isLoading && installs.length === 0) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
        <Loader2 className="mr-1.5 size-3.5 animate-spin" />
        {t("mcp.loading")}
      </div>
    );
  }

  if (filtered.length === 0) {
    return (
      <HubEmptyState
        description={
          searchQuery
            ? t("mcp.noMatchDescription")
            : t("mcp.emptyDescription")
        }
        icon={McpIcon}
        title={
          searchQuery
            ? t("mcp.noMatchTitle", { query: searchQuery })
            : t("mcp.emptyTitle")
        }
      />
    );
  }

  return (
    <div className="space-y-1">
      {filtered.map((install) => (
        <McpRow
          install={install}
          key={install.id}
          onSelectionChange={onSelectionChange}
          selectedInstallIds={selectedInstallIds}
          selectedToolIds={selectedToolIds}
        />
      ))}
    </div>
  );
}
