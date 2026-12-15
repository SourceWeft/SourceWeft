import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { McpReviewQueue } from "../_components/mcp-review-queue";

export default function McpReviewPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <McpReviewQueue />
      </Suspense>
    </AdminPage>
  );
}
