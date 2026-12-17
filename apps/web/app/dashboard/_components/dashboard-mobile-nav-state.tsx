"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import type { SettingsCenterTab } from "./dashboard-settings-center/types";

export type DashboardMobileView = "main" | "me" | "observability";

/** The settings sections the phone's Me page has. */
export type MobileMePanel = Exclude<SettingsCenterTab, "local" | "browsers">;

type DashboardMobileNavState = {
  view: DashboardMobileView;
  /** The section the Me page starts on, or its list. */
  mePanel: MobileMePanel | null;
  openMain: () => void;
  openMe: () => void;
  openMePanel: (panel: MobileMePanel) => void;
  openObservability: () => void;
};

const DashboardMobileNavContext =
  React.createContext<DashboardMobileNavState | null>(null);

export function DashboardMobileNavProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [view, setView] = React.useState<DashboardMobileView>("main");
  const [mePanel, setMePanel] = React.useState<MobileMePanel | null>(null);
  const pathname = usePathname();
  // Opening a page or a conversation from the drawer leaves the Me page.
  React.useEffect(() => {
    setView("main");
  }, [pathname]);

  const value = React.useMemo<DashboardMobileNavState>(
    () => ({
      view,
      mePanel,
      openMain: () => setView("main"),
      openMe: () => {
        setMePanel(null);
        setView("me");
      },
      openMePanel: (panel) => {
        setMePanel(panel);
        setView("me");
      },
      openObservability: () => setView("observability"),
    }),
    [view, mePanel],
  );

  return (
    <DashboardMobileNavContext.Provider value={value}>
      {children}
    </DashboardMobileNavContext.Provider>
  );
}

/** The phone's current view, or "main" where no provider is mounted (the loading shell). */
export function useDashboardMobileView(): DashboardMobileView {
  return React.useContext(DashboardMobileNavContext)?.view ?? "main";
}

export function useDashboardMobileNav() {
  const context = React.useContext(DashboardMobileNavContext);
  if (!context) {
    throw new Error(
      "useDashboardMobileNav must be used within DashboardMobileNavProvider",
    );
  }
  return context;
}
