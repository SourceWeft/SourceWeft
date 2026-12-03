"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Brain,
  Globe,
  Info,
  LayoutGrid,
  Receipt,
  ShieldCheck,
  User,
  Users,
  X,
  Monitor,
} from "lucide-react";
import { useDesktopSettings } from "./use-desktop-settings";
import { LocalHostPanel } from "./local-host-panel";
import { useBillingAvailable } from "../../../../lib/billing-edition/capabilities";
import { usePurchasesAllowed } from "../../../../lib/native-host";
import {
  isSettingsTabAvailable,
  resolveSettingsTab,
} from "../../../../lib/billing-edition/visibility";
import { browserDevicesClient } from "../../../../lib/sdk";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import { cn } from "@sourceweft/ui-web/lib/utils";
import { AboutPanel } from "./about-panel";
import { AccountPanel } from "./account-panel";
import { BillingPanel } from "./billing-panel";
import { BrowserDevicesPanel } from "./browser-devices-panel";
import { MemoryPanel } from "./memory-panel";
import { TeamPanel } from "./team-panel";
import { TrustRulesPanel } from "./trust-rules-panel";
import { UsagePanel } from "./usage-panel";
import type { BillingScope, SettingsCenterTab } from "./types";

const menuItems: Array<{
  key: SettingsCenterTab;
  labelKey: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: "account", labelKey: "nav.profile", icon: User },
  { key: "team", labelKey: "nav.team", icon: Users },
  // Workspace membership is per-workspace, not an account setting — it lives in
  // the standalone WorkspaceMembersDialog opened from the sidebar.
  { key: "usage", labelKey: "nav.usage", icon: LayoutGrid },
  { key: "billing", labelKey: "nav.billing", icon: Receipt },
  { key: "approvals", labelKey: "nav.approvals", icon: ShieldCheck },
  { key: "memory", labelKey: "nav.memory", icon: Brain },
  { key: "browsers", labelKey: "nav.browsers", icon: Globe },
];

/**
 * Whether the account has a connected browser, asked each time the dialog
 * opens. Without one there is nothing to manage and no entry is shown; that
 * covers a deployment with no extension configured, where the list is empty.
 * A failed listing hides the entry too.
 * Disconnecting the last one keeps the panel until the dialog is reopened.
 */
function useHasBrowsers(open: boolean) {
  const [hasBrowsers, setHasBrowsers] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    let active = true;
    browserDevicesClient.list().then(
      ({ devices }) => {
        if (active) setHasBrowsers(devices.length > 0);
      },
      () => {
        if (active) setHasBrowsers(false);
      },
    );
    return () => {
      active = false;
    };
  }, [open]);
  return hasBrowsers;
}

export function DashboardSettingsCenterModal({
  open,
  onOpenChange,
  userName,
  userEmail,
  userImage,
  initials,
  teamName,
  initialTab,
  hasTeam = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userName?: string;
  userEmail?: string;
  userImage?: string | null;
  initials: string;
  teamName?: string;
  initialTab: SettingsCenterTab;
  hasTeam?: boolean;
}) {
  const t = useTranslations("dashboardSettings");
  const billingAvailable = useBillingAvailable();
  const purchasesAllowed = usePurchasesAllowed();
  const [requestedTab, setActiveTab] =
    React.useState<SettingsCenterTab>(initialTab);
  const hasBrowsers = useHasBrowsers(open);
  const activeTab =
    requestedTab === "browsers" && !hasBrowsers
      ? "account"
      : resolveSettingsTab(requestedTab, billingAvailable, purchasesAllowed);
  const [scope, setScope] = React.useState<BillingScope>(
    hasTeam ? "team" : "personal",
  );
  const wasOpenRef = React.useRef(open);
  const { isDesktop, isLocalPc } = useDesktopSettings();
  const visibleMenuItems = [
    ...menuItems,
    ...(isLocalPc
      ? [
          {
            key: "local" as const,
            labelKey: "nav.localComputer",
            icon: Monitor,
          },
        ]
      : []),
    { key: "about" as const, labelKey: "nav.about", icon: Info },
  ];

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      setActiveTab(initialTab);
    }
    wasOpenRef.current = open;
  }, [open, initialTab, billingAvailable]);

  React.useEffect(() => {
    if (!hasTeam) setScope("personal");
  }, [hasTeam]);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="settings-center h-[min(780px,calc(100svh-2rem))] w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border/80 bg-background p-0 shadow-2xl sm:w-[min(900px,calc(100vw-2rem))] sm:max-w-[min(900px,calc(100vw-2rem))]"
        constrainWidth={false}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("nav.srTitle")}</DialogTitle>
        <div className="settings-center-grid grid h-full min-h-0 grid-cols-1 sm:grid-cols-[180px_minmax(0,1fr)]">
          {/* ── Sidebar ── */}
          <aside className="flex min-h-0 flex-col border-b border-border/70 bg-muted/30 sm:border-b-0 sm:border-r">
            {/* User identity */}
            <div className="border-b border-border/70 px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                  {initials}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-foreground">
                    {userName ?? t("nav.userFallback")}
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {userEmail}
                  </p>
                </div>
              </div>
            </div>

            {/* Nav */}
            <nav className="flex-1 overflow-y-auto px-2.5 py-2.5">
              <div className="space-y-0.5">
                {isDesktop && (
                  <p className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted-foreground">
                    {t("nav.accountGroup")}
                  </p>
                )}
                {visibleMenuItems
                  .filter((item) =>
                    item.key === "browsers"
                      ? hasBrowsers
                      : isSettingsTabAvailable(
                          item.key,
                          billingAvailable,
                          purchasesAllowed,
                        ),
                  )
                  .map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.key;
                    return (
                      <React.Fragment key={item.key}>
                        {isDesktop &&
                          item.key === (isLocalPc ? "local" : "about") && (
                            <p className="mt-3 border-t border-border/70 px-2.5 pb-1.5 pt-3 text-[11px] font-medium text-muted-foreground">
                              {t("nav.desktopGroup")}
                            </p>
                          )}
                        <button
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors",
                            active
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                          )}
                          key={item.key}
                          onClick={() => setActiveTab(item.key)}
                          type="button"
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          {t(item.labelKey)}
                        </button>
                      </React.Fragment>
                    );
                  })}
              </div>
            </nav>
          </aside>

          {/* ── Content ── */}
          <div className="relative min-h-0 overflow-hidden">
            {/* Close button */}
            <button
              aria-label={t("nav.close")}
              className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => onOpenChange(false)}
              type="button"
            >
              <X className="h-4 w-4" />
            </button>

            {/* Scrollable area */}
            <div className="settings-center-content absolute inset-0 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-6 pt-5 pr-12 sm:pl-6">
              {activeTab === "account" && (
                <AccountPanel
                  initials={initials}
                  userEmail={userEmail}
                  userImage={userImage}
                  userName={userName}
                />
              )}
              {activeTab === "team" && (
                <TeamPanel
                  hasTeam={hasTeam}
                  onScopeChange={setScope}
                  scope={scope}
                  teamName={teamName}
                />
              )}
              {activeTab === "usage" && <UsagePanel />}
              {activeTab === "billing" && <BillingPanel />}
              {activeTab === "approvals" && <TrustRulesPanel />}
              {activeTab === "memory" && <MemoryPanel />}
              {activeTab === "browsers" && <BrowserDevicesPanel />}
              {activeTab === "local" && isLocalPc && <LocalHostPanel />}
              {activeTab === "about" && <AboutPanel />}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
