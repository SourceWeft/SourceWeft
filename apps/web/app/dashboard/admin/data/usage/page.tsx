import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { UsageMetrics } from "./_components/usage-metrics";

export default function AdminUsageMetricsPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <UsageMetrics />
      </Suspense>
    </AdminPage>
  );
}
