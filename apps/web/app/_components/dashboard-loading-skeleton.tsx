"use client";

import { usePathname } from "next/navigation";
import { SidebarProvider } from "@sourceweft/ui-web/components/ui/sidebar";
import {
  DashboardWorkspaceLayout,
  useWorkspaceLayout,
} from "../dashboard/_components/dashboard-workspace-layout";
import {
  CONVERSATION_PREFERENCE_SCRIPT,
  CONVERSATION_WIDTH,
  RAIL_WIDTH,
  UNMEASURED_CONVERSATIONS_CLASS,
  UNMEASURED_RAIL_CLASS,
} from "../dashboard/_components/workspace-layout";
import { DashboardSidebarBrand } from "../dashboard/_components/dashboard-sidebar-brand";
import { DashboardPageNavigation } from "../dashboard/_components/dashboard-page-navigation";
import {
  ChatThreadPagePanelSkeleton,
  DashboardContentRouteSkeleton,
  DashboardSidebarSkeleton,
  DashboardSkeletonContentForPath,
  isChatRoute,
} from "./route-loading-skeleton";

// Route loading renders inside the existing dashboard shell.
export function DashboardLoadingSkeleton() {
  const pathname = usePathname();
  return (
    <DashboardContentRouteSkeleton>
      <div className="flex h-full min-h-0 flex-col">
        <DashboardSkeletonContentForPath pathname={pathname} />
      </div>
    </DashboardContentRouteSkeleton>
  );
}

function DashboardLoadingShellContent({
  pathname,
}: {
  pathname?: string | null;
}) {
  const {
    ready,
    conversationsDocked,
    conversationRoute,
    railWidth,
    desktopTitlebar,
  } = useWorkspaceLayout();
  // Unmeasured (the server HTML): render both columns and let CSS decide.
  const showRail = !ready || railWidth > 0;
  const showConversations = ready ? conversationsDocked : conversationRoute;

  return (
    <>
      {!ready && (
        <script
          // Runs only from the server HTML; React must not run it on the client.
          type={typeof window === "undefined" ? undefined : "text/plain"}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: CONVERSATION_PREFERENCE_SCRIPT }}
        />
      )}
      {showRail && (
        <div className={ready ? "contents" : UNMEASURED_RAIL_CLASS}>
          <DashboardSidebarSkeleton
            width={RAIL_WIDTH}
            collapsed
            desktopTitlebar={desktopTitlebar}
            brand={<DashboardSidebarBrand collapsed />}
          />
        </div>
      )}
      {showConversations && (
        <div className={ready ? "contents" : UNMEASURED_CONVERSATIONS_CLASS}>
          <DashboardSidebarSkeleton
            width={CONVERSATION_WIDTH}
            desktopTitlebar={desktopTitlebar}
          />
        </div>
      )}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pb-[env(safe-area-inset-bottom)] md:pb-0">
        <DashboardPageNavigation />
        <DashboardSkeletonContentForPath pathname={pathname} />
      </section>
    </>
  );
}

// Session loading owns the shell and shares its sizing and saved preferences.
export function DashboardShellRouteSkeleton({
  pathname,
  embedMode = false,
}: {
  pathname?: string | null;
  embedMode?: boolean;
}) {
  if (
    embedMode ||
    pathname === "/dashboard/hub-window" ||
    pathname === "/dashboard/preview-window"
  ) {
    return (
      <main className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background">
        {/* A bare frame is an embedded thread or the admin area; only the
            former is a chat. */}
        {embedMode && isChatRoute(pathname) ? (
          <ChatThreadPagePanelSkeleton />
        ) : (
          <DashboardSkeletonContentForPath pathname={pathname} />
        )}
      </main>
    );
  }
  return (
    <SidebarProvider className="!h-dvh !min-h-0 overflow-hidden overscroll-none">
      <DashboardWorkspaceLayout>
        <DashboardLoadingShellContent pathname={pathname} />
      </DashboardWorkspaceLayout>
    </SidebarProvider>
  );
}
