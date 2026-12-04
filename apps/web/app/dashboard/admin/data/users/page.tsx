import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { UsersMetrics } from "./_components/users-metrics";

export default function AdminUserMetricsPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <UsersMetrics />
      </Suspense>
    </AdminPage>
  );
}
