import { useLocale as useDisplayLocale } from "next-intl";
import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Link2,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Alert,
  AlertDescription,
} from "@sourceweft/ui-web/components/ui/alert";
import { Badge } from "@sourceweft/ui-web/components/ui/badge";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@sourceweft/ui-web/components/ui/dropdown-menu";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import { ScrollArea } from "@sourceweft/ui-web/components/ui/scroll-area";
import { cn } from "@sourceweft/ui-web/lib/utils";

import { HubEmptyState } from "../components/hub-empty-state";
import {
  connectorCatalogCategories,
  connectorCatalogForAvailableTypes,
} from "./catalog";
import { AddApiKeyDialog } from "./add-api-key-dialog";
import { AddBookstackDialog } from "./add-bookstack-dialog";
import { AddDevDialog } from "./add-dev-dialog";
import { AddCredentialDialog } from "./add-credential-dialog";
import { AddFeedDialog } from "./add-feed-dialog";
import { AddForumDialog } from "./add-forum-dialog";
import { AddGhostDialog } from "./add-ghost-dialog";
import { AddWordpressDialog } from "./add-wordpress-dialog";
import { GmailBrokerNoticeDialog } from "./gmail-broker-notice-dialog";
import { needsGmailBrokerNotice, type GmailUsageMode } from "./gmail-mode";
import {
  ActiveConnectorCard,
  ConnectorCatalogCard,
  connectorNeedsReconnect,
  getCatalogConnector,
  getCatalogStatus,
  getConnectorAccountLabel,
  getConnectorDisplayName,
} from "./components";
import type {
  BookstackAddInput,
  BookstackCheckInput,
  BookstackCheckResult,
  ConnectorAccountItem,
  ConnectorCatalogItem,
  ConnectorItem,
  ConnectorManifestInfo,
  ConnectorReadinessState,
  ConnectorWebhookConfig,
  ConnectorWebhookEventItem,
  CredentialAddInput,
  CredentialCheckInput,
  CredentialCheckResult,
  DevAddInput,
  DevCheckInput,
  DevCheckResult,
  FeedCheckResult,
  ForumAddInput,
  ForumCheckInput,
  ForumCheckResult,
  GhostAddInput,
  GhostCheckInput,
  GhostCheckResult,
  SiteAddInput,
  SiteCheckInput,
  SiteCheckResult,
} from "./types";

export type ManageConnectorsTab = "all" | "active";

function connectorCatalogMatches(
  item: ConnectorCatalogItem,
  searchQuery: string,
) {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return [
    item.name,
    item.category,
    item.description,
    ...item.capabilities,
  ].some((value) => value.toLowerCase().includes(q));
}

function connectorMatchesSearch(connector: ConnectorItem, searchQuery: string) {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return [
    getConnectorDisplayName(connector),
    getConnectorAccountLabel(connector),
    connector.name,
    connector.status,
    connector.meta,
    connector.raw.connectorType,
    connector.raw.lastError ?? "",
  ].some((value) => (value ?? "").toLowerCase().includes(q));
}

export function ManageConnectorsDialog({
  accounts,
  availableConnectorTypes,
  connectorBusyById,
  connectorManifestInfoByType,
  connectorReadinessById,
  connectors,
  connectorWaitingByType,
  initialTab,
  isLoading,
  loadingError,
  onAddLoginFlow,
  onCancelConnector,
  onConnectConnector,
  onCopyWebhook,
  onCheckBookstack,
  onCheckCredential,
  onCheckDev,
  onCheckFeed,
  onCheckForum,
  onCheckGhost,
  onCheckSite,
  onCreateConnector,
  onDisconnectConnector,
  onOpenChange,
  onOpenSettings,
  onSubmitBookstack,
  onSubmitCredential,
  onSubmitDev,
  onSubmitFeed,
  onSubmitForum,
  onSubmitGhost,
  onSubmitSite,
  onSyncConnector,
  onToggleConnectorStatus,
  open,
  webhookConfigsById,
  webhookEventsByConnectorId,
}: {
  accounts: ConnectorAccountItem[];
  availableConnectorTypes: string[];
  connectorBusyById: Record<string, boolean>;
  connectorManifestInfoByType: Record<string, ConnectorManifestInfo>;
  connectorReadinessById: Record<string, ConnectorReadinessState>;
  connectors: ConnectorItem[];
  connectorWaitingByType: Record<string, boolean>;
  initialTab: ManageConnectorsTab;
  isLoading: boolean;
  loadingError: string | null;
  onAddLoginFlow: (item: ConnectorCatalogItem) => void;
  onCancelConnector: (item: ConnectorCatalogItem) => void;
  onConnectConnector: (
    item: ConnectorCatalogItem,
    gmailMode?: GmailUsageMode,
  ) => void;
  onCheckBookstack: (
    input: BookstackCheckInput,
  ) => Promise<BookstackCheckResult>;
  onCheckCredential: (
    input: CredentialCheckInput,
  ) => Promise<CredentialCheckResult>;
  onCheckDev: (input: DevCheckInput) => Promise<DevCheckResult>;
  onCheckFeed: (feedUrl: string) => Promise<FeedCheckResult>;
  onCheckForum: (input: ForumCheckInput) => Promise<ForumCheckResult>;
  onCheckGhost: (input: GhostCheckInput) => Promise<GhostCheckResult>;
  onCheckSite: (input: SiteCheckInput) => Promise<SiteCheckResult>;
  onCopyWebhook: (value: string) => void;
  onCreateConnector: (item: ConnectorCatalogItem) => void;
  onDisconnectConnector: (connector: ConnectorItem) => void;
  onOpenChange: (open: boolean) => void;
  onOpenSettings: (connector: ConnectorItem) => void;
  onSubmitBookstack: (input: BookstackAddInput) => Promise<void>;
  onSubmitCredential: (input: CredentialAddInput) => Promise<void>;
  onSubmitDev: (input: DevAddInput) => Promise<void>;
  onSubmitFeed: (input: { name: string; feedUrl: string }) => Promise<void>;
  onSubmitForum: (input: ForumAddInput) => Promise<void>;
  onSubmitGhost: (input: GhostAddInput) => Promise<void>;
  onSubmitSite: (input: SiteAddInput) => Promise<void>;
  onSyncConnector: (connector: ConnectorItem) => void;
  onToggleConnectorStatus: (connector: ConnectorItem) => void;
  open: boolean;
  webhookConfigsById: Record<string, ConnectorWebhookConfig | null>;
  webhookEventsByConnectorId: Record<string, ConnectorWebhookEventItem[]>;
}) {
  const displayLocale = useDisplayLocale();
  const t = useTranslations("dashboardSourcesHub");
  const [tab, setTab] = useState<ManageConnectorsTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingGmail, setPendingGmail] = useState<ConnectorCatalogItem | null>(
    null,
  );
  const [gmailMode, setGmailMode] = useState<GmailUsageMode>("tools");
  const [pendingGmailBrokerNotice, setPendingGmailBrokerNotice] =
    useState<ConnectorCatalogItem | null>(null);
  // Add-only catalog item (`addMode`) whose add dialog is open.
  const [pendingFeed, setPendingFeed] = useState<ConnectorCatalogItem | null>(
    null,
  );
  // Add-only credential catalog item (`addMode === "credential"`) whose
  // endpoint/credential dialog is open.
  const [pendingCredential, setPendingCredential] =
    useState<ConnectorCatalogItem | null>(null);
  // Add-only API-key catalog item (`addMode === "api_key"`) whose dialog is
  // open: Zotero's library ID and key, Ghost's API URL and Content API key,
  // BookStack's address and API token, or DEV Community's users and optional
  // API key.
  const [pendingApiKey, setPendingApiKey] =
    useState<ConnectorCatalogItem | null>(null);
  // Add-only forum catalog item (`addMode === "forum_url"`) whose forum
  // address dialog is open.
  const [pendingForum, setPendingForum] = useState<ConnectorCatalogItem | null>(
    null,
  );
  // Add-only WordPress catalog item (`addMode === "site_url"`) whose site
  // address and access dialog is open.
  const [pendingSite, setPendingSite] = useState<ConnectorCatalogItem | null>(
    null,
  );
  const activeConnectors = connectors.filter(
    (connector) => connector.status !== "disabled",
  );
  const disabledConnectors = connectors.filter(
    (connector) => connector.status === "disabled",
  );
  const visibleCatalog = connectorCatalogForAvailableTypes(
    availableConnectorTypes,
  ).filter((item) => connectorCatalogMatches(item, searchQuery));
  const visibleManagedConnectors = connectors.filter((connector) =>
    connectorMatchesSearch(connector, searchQuery),
  );
  const filterLabel =
    tab === "active"
      ? t("connectors.filterManaged")
      : t("connectors.filterAll");

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [initialTab, open]);

  function beginConnect(item: ConnectorCatalogItem) {
    if (item.id !== "gmail") {
      onConnectConnector(item);
      return;
    }
    const gmailManifestInfo = connectorManifestInfoByType.gmail;
    if (gmailManifestInfo?.supportsIndexing === false) {
      // A tools-only Gmail has no mode to choose: there is nothing to index.
      // A Composio-brokered authorization still needs the notice below before
      // redirecting; any other tools-only broker (none exists today) connects
      // directly, same as it would for any other non-indexable connector.
      if (needsGmailBrokerNotice(item.id, gmailManifestInfo)) {
        setPendingGmailBrokerNotice(item);
        return;
      }
      onConnectConnector(item, "tools");
      return;
    }
    setGmailMode("tools");
    setPendingGmail(item);
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="grid h-[min(860px,calc(100svh-1rem))] w-[min(980px,calc(100vw-1rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0"
        constrainWidth={false}
      >
        <>
          <DialogHeader className="border-b px-4 py-3 pr-11 text-left sm:px-5 sm:py-4 sm:pr-12">
            <div className="min-w-0">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <DialogTitle className="text-lg sm:text-xl">
                  {t("connectors.manageTitle")}
                </DialogTitle>
                <Badge
                  className="h-5 shrink-0 px-1.5 text-[10px]"
                  variant="secondary"
                >
                  {t("counts.active", { count: activeConnectors.length })}
                </Badge>
                {disabledConnectors.length > 0 ? (
                  <Badge
                    className="h-5 shrink-0 px-1.5 text-[10px]"
                    variant="outline"
                  >
                    {t("connectors.disabledCount", {
                      count: disabledConnectors.length,
                    })}
                  </Badge>
                ) : null}
              </div>
              <DialogDescription className="mt-1 max-w-[680px] text-xs leading-5 sm:text-sm">
                {t("connectors.manageDescription")}
              </DialogDescription>
            </div>
            <div className="mt-3 grid min-w-0 gap-2 md:grid-cols-[minmax(0,auto)_minmax(220px,320px)] md:items-center md:justify-between">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    className="h-9 w-full justify-between gap-2 rounded-lg px-3 text-xs md:w-48"
                    type="button"
                    variant="outline"
                  >
                    <span className="min-w-0 truncate text-left">
                      <span className="text-muted-foreground">
                        {t("connectors.filter")}
                      </span>{" "}
                      {filterLabel}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-48">
                  <DropdownMenuItem onSelect={() => setTab("all")}>
                    <CheckCircle2
                      className={cn("size-3.5", tab !== "all" && "opacity-0")}
                    />
                    {t("connectors.filterAll")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTab("active")}>
                    <CheckCircle2
                      className={cn(
                        "size-3.5",
                        tab !== "active" && "opacity-0",
                      )}
                    />
                    {t("connectors.filterManaged")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <div className="relative min-w-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="h-9 rounded-lg bg-muted/35 pr-8 pl-8 text-sm"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={t("connectors.searchPlaceholder")}
                  value={searchQuery}
                />
                {searchQuery ? (
                  <button
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setSearchQuery("")}
                    type="button"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
          </DialogHeader>

          <ScrollArea className="min-h-0">
            <div className="space-y-4 px-4 py-4 sm:px-5">
              {loadingError ? (
                <Alert variant="destructive">
                  <AlertDescription>{loadingError}</AlertDescription>
                </Alert>
              ) : null}
              {isLoading ? (
                <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  {t("connectors.loading")}
                </div>
              ) : null}

              {tab === "all" ? (
                <div className="mt-0 space-y-4">
                  {connectorCatalogCategories.map((category) => {
                    const items = visibleCatalog.filter(
                      (item) => item.category === category,
                    );
                    if (items.length === 0) return null;
                    return (
                      <section className="space-y-2" key={category}>
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-medium text-muted-foreground">
                            {t(`connectors.category.${category}`)}
                          </h3>
                          <span className="text-[10px] text-muted-foreground">
                            {items.length}
                          </span>
                        </div>
                        <div className="grid gap-2.5 lg:grid-cols-2">
                          {items.map((item) => {
                            const connector = getCatalogConnector(
                              item,
                              connectors,
                            );
                            const status = getCatalogStatus(
                              {
                                item,
                                connectors,
                                accounts,
                                connectorBusyById,
                                connectorWaitingByType,
                                connectorReadinessById,
                                webhookConfigsById,
                                t,
                              },
                              displayLocale,
                            );
                            return (
                              <ConnectorCatalogCard
                                connector={connector}
                                item={item}
                                key={item.id}
                                onAddApiKey={setPendingApiKey}
                                onAddCredential={setPendingCredential}
                                onAddLoginFlow={onAddLoginFlow}
                                onAddFeed={setPendingFeed}
                                onAddForum={setPendingForum}
                                onAddSite={setPendingSite}
                                onCancelConnector={onCancelConnector}
                                onConfigure={() => {
                                  if (connector) {
                                    onOpenSettings(connector);
                                    return;
                                  }
                                  setTab("active");
                                }}
                                onConnectConnector={beginConnect}
                                onCreateConnector={onCreateConnector}
                                onDisconnect={onDisconnectConnector}
                                onReconnectConnector={beginConnect}
                                status={status}
                                supportsIndexing={
                                  connectorManifestInfoByType[item.id]
                                    ?.supportsIndexing
                                }
                              />
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                  {visibleCatalog.length === 0 ? (
                    <HubEmptyState
                      description={t("connectors.noMatchDescription")}
                      icon={Search}
                      title={t("connectors.noMatchTitle", {
                        query: searchQuery,
                      })}
                    />
                  ) : null}
                </div>
              ) : (
                <div className="mt-0 space-y-3">
                  {visibleManagedConnectors.length > 0 ? (
                    visibleManagedConnectors.map((connector) => (
                      <ActiveConnectorCard
                        connector={connector}
                        connectorBusyById={connectorBusyById}
                        connectorReadinessById={connectorReadinessById}
                        key={connector.id}
                        needsReconnect={connectorNeedsReconnect(
                          connector,
                          accounts,
                        )}
                        onBackToCatalog={() => setTab("all")}
                        onCopyWebhook={onCopyWebhook}
                        onDisconnect={onDisconnectConnector}
                        onOpenSettings={onOpenSettings}
                        onSyncConnector={onSyncConnector}
                        onToggleStatus={onToggleConnectorStatus}
                        webhookConfig={webhookConfigsById[connector.id] ?? null}
                        webhookEvents={
                          webhookEventsByConnectorId[connector.id] ?? []
                        }
                      />
                    ))
                  ) : (
                    <HubEmptyState
                      description={
                        searchQuery
                          ? t("connectors.managedNoMatchDescription")
                          : t("connectors.managedEmptyDescription")
                      }
                      icon={Link2}
                      title={
                        searchQuery
                          ? t("connectors.noMatchTitle", {
                              query: searchQuery,
                            })
                          : t("connectors.noConnectorsTitle")
                      }
                    />
                  )}
                </div>
              )}
            </div>
          </ScrollArea>
        </>
      </DialogContent>
      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingGmail(null);
        }}
        open={pendingGmail !== null}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("connectors.gmail.modeTitle")}</DialogTitle>
            <DialogDescription>
              {t("connectors.gmail.modeDescription")}
            </DialogDescription>
          </DialogHeader>
          <div
            className="space-y-2"
            role="radiogroup"
            aria-label={t("connectors.gmail.modeTitle")}
          >
            {(["tools", "index", "both"] as const).map((mode) => (
              <label
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm",
                  gmailMode === mode && "border-primary bg-primary/5",
                )}
                key={mode}
              >
                <input
                  checked={gmailMode === mode}
                  className="mt-1 accent-primary"
                  name="gmail-usage-mode"
                  onChange={() => setGmailMode(mode)}
                  type="radio"
                  value={mode}
                />
                <span className="space-y-0.5">
                  <span className="block font-medium">
                    {t(`connectors.gmail.mode.${mode}.title`)}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t(`connectors.gmail.mode.${mode}.description`)}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("connectors.gmail.modeScopeNote")}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              onClick={() => setPendingGmail(null)}
              type="button"
              variant="outline"
            >
              {t("connectors.gmail.modeCancel")}
            </Button>
            <Button
              onClick={() => {
                if (!pendingGmail) return;
                onConnectConnector(pendingGmail, gmailMode);
                setPendingGmail(null);
              }}
              type="button"
            >
              {t("connectors.gmail.modeContinue")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <AddFeedDialog
        onAdd={onSubmitFeed}
        onCheck={onCheckFeed}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingFeed(null);
        }}
        open={pendingFeed !== null}
      />
      <AddCredentialDialog
        onAdd={onSubmitCredential}
        onCheck={onCheckCredential}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingCredential(null);
        }}
        open={pendingCredential !== null}
      />
      {/* The api_key dispatch is by catalog id, with Zotero as the implicit
          default: a further api_key connector needs its own entry here (and in
          RotateCredentialDialog) or a catalog field naming its dialog. */}
      <AddApiKeyDialog
        onAdd={onSubmitCredential}
        onCheck={onCheckCredential}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingApiKey(null);
        }}
        open={
          pendingApiKey !== null &&
          pendingApiKey.id !== "ghost" &&
          pendingApiKey.id !== "bookstack" &&
          pendingApiKey.id !== "dev"
        }
      />
      <AddGhostDialog
        onAdd={onSubmitGhost}
        onCheck={onCheckGhost}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingApiKey(null);
        }}
        open={pendingApiKey?.id === "ghost"}
      />
      <AddBookstackDialog
        onAdd={onSubmitBookstack}
        onCheck={onCheckBookstack}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingApiKey(null);
        }}
        open={pendingApiKey?.id === "bookstack"}
      />
      <AddDevDialog
        onAdd={onSubmitDev}
        onCheck={onCheckDev}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingApiKey(null);
        }}
        open={pendingApiKey?.id === "dev"}
      />
      <AddForumDialog
        onAdd={onSubmitForum}
        onCheck={onCheckForum}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingForum(null);
        }}
        open={pendingForum !== null}
      />
      <AddWordpressDialog
        onAdd={onSubmitSite}
        onCheck={onCheckSite}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingSite(null);
        }}
        open={pendingSite !== null}
      />
      <GmailBrokerNoticeDialog
        item={pendingGmailBrokerNotice}
        onContinue={(item) => {
          onConnectConnector(item, "tools");
          setPendingGmailBrokerNotice(null);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingGmailBrokerNotice(null);
        }}
      />
    </Dialog>
  );
}
